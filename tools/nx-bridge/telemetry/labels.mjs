/** Label allow-lists and cardinality-safe resource keys. */
import {
  ALLOWED_LABEL_KEYS,
  DEFAULT_MAX_LABEL_CHARS,
  LABEL_VALUE_ALLOW,
  OTHER_LABEL,
  OVERFLOW_LABEL,
  RESOURCE_CATALOG,
} from './constants.mjs'
import { normalizeReason } from './reason-codes.mjs'
import { isForbiddenKey, redactString } from './redaction.mjs'
import { asObject, asString } from './guards.mjs'

const REASON_SET = null // filled lazily via normalizeReason

export function allowedLabelKey(key) {
  if (typeof key !== 'string') return false
  if (isForbiddenKey(key)) return false
  return ALLOWED_LABEL_KEYS.includes(key)
}

export function clipLabelValue(value, max = DEFAULT_MAX_LABEL_CHARS) {
  const s = asString(value, '')
  if (!s) return ''
  const clean = redactString(s)
  if (clean !== s) return OTHER_LABEL
  if (clean.length > max) return clean.slice(0, max)
  return clean
}

export function catalogResource(raw) {
  if (raw === undefined || raw === null || raw === '') return null
  const key = String(raw)
  if (RESOURCE_CATALOG[key]) return RESOURCE_CATALOG[key]
  const lower = key.toLowerCase()
  for (const [k, v] of Object.entries(RESOURCE_CATALOG)) {
    if (k.toLowerCase() === lower) return v
  }
  return null
}

/**
 * Map a free-form repo or site identifier onto a low-cardinality resource label.
 * Unknown ids become `other`. They are never used as raw label values.
 */
export function resourceLabel(raw) {
  return catalogResource(raw) ?? OTHER_LABEL
}

export function normalizeLabelValue(key, value) {
  if (!allowedLabelKey(key)) return null
  if (value === OVERFLOW_LABEL) return OVERFLOW_LABEL
  if (key === 'reason') {
    const r = normalizeReason(value)
    return r
  }
  if (key === 'resource') return resourceLabel(value)
  if (key === 'le') {
    if (value === '+Inf') return '+Inf'
    const n = Number(value)
    return Number.isFinite(n) ? String(n) : null
  }
  if (key === 'quantile') {
    const n = Number(value)
    return Number.isFinite(n) && n >= 0 && n <= 1 ? String(n) : null
  }
  const allow = LABEL_VALUE_ALLOW[key]
  if (allow) return allow.includes(value) ? value : OTHER_LABEL
  if (key === 'metric' || key === 'label') {
    const clipped = clipLabelValue(value)
    return clipped || OTHER_LABEL
  }
  const clipped = clipLabelValue(value)
  return clipped || OTHER_LABEL
}

/**
 * Drop forbidden / unknown keys and normalize values. Returns a new plain object.
 * Never throws.
 */
export function normalizeLabels(input) {
  const src = asObject(input) || {}
  const out = {}
  for (const [k, v] of Object.entries(src)) {
    if (!allowedLabelKey(k)) continue
    if (v === undefined || v === null) continue
    const nv = normalizeLabelValue(k, v)
    if (nv === null || nv === '') continue
    out[k] = nv
  }
  return out
}

export function labelsEqual(a, b) {
  const aa = normalizeLabels(a)
  const bb = normalizeLabels(b)
  const ka = Object.keys(aa).sort()
  const kb = Object.keys(bb).sort()
  if (ka.length !== kb.length) return false
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i] || aa[ka[i]] !== bb[kb[i]]) return false
  }
  return true
}

export function sortLabels(labels) {
  const n = normalizeLabels(labels)
  const out = {}
  for (const k of Object.keys(n).sort()) out[k] = n[k]
  return out
}

export { OTHER_LABEL, OVERFLOW_LABEL, REASON_SET }
