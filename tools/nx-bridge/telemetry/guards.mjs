/** Runtime guards. Every helper returns a value; none throw to callers. */
import { ACTIONS, MODES, SOURCES, STATUSES } from './constants.mjs'

export function asObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
}

export function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

export function asFinite(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

export function asInteger(value, fallback = null) {
  const n = asFinite(value, fallback)
  if (n === null) return fallback
  const i = Math.trunc(n)
  return Number.isFinite(i) ? i : fallback
}

export function asNonNegative(value, fallback = null) {
  const n = asFinite(value, fallback)
  if (n === null) return fallback
  return n < 0 ? fallback : n
}

export function asArray(value) {
  return Array.isArray(value) ? value : null
}

export function asBoolean(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback
}

export function clamp(value, min, max) {
  const n = asFinite(value, min)
  if (n < min) return min
  if (n > max) return max
  return n
}

export function pickEnum(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback
}

export function pickSource(value, fallback = null) {
  return pickEnum(value, SOURCES, fallback)
}

export function pickAction(value, fallback = null) {
  return pickEnum(value, ACTIONS, fallback)
}

export function pickStatus(value, fallback = null) {
  return pickEnum(value, STATUSES, fallback)
}

export function pickMode(value, fallback = null) {
  return pickEnum(value, MODES, fallback)
}

export function hasOwn(object, key) {
  return Boolean(asObject(object)) && Object.prototype.hasOwnProperty.call(object, key)
}

export function frozen(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return Object.freeze(value.map(frozen))
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = frozen(v)
  return Object.freeze(out)
}

export function errorMessage(err) {
  if (!err) return 'unknown'
  if (typeof err === 'string') return err.slice(0, 200)
  if (typeof err.message === 'string') return err.message.slice(0, 200)
  return 'unknown'
}
