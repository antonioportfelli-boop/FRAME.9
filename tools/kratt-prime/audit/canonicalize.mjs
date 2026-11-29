/** Deterministic key-sorted canonicalization and sha256. Never throws. */
import { createHash } from 'node:crypto'
import { inspectValue } from '../policy/inspect.mjs'

export const GENESIS_HASH = '0'.repeat(64)

/**
 * @param {unknown} value
 * @returns {string}
 */
export function sha256Hex(value) {
  try {
    return createHash('sha256').update(String(value), 'utf8').digest('hex')
  } catch {
    return createHash('sha256').update('canonicalization_failed', 'utf8').digest('hex')
  }
}

/**
 * Canonical form of an already-plain value. Returns null on hostility.
 * Key order is sorted; array order is preserved.
 * @param {unknown} value
 * @returns {string|null}
 */
export function canonicalizeUnsafe(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeUnsafe(item)).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeUnsafe(value[k])}`).join(',')}}`
  }
  const text = JSON.stringify(value)
  return text === undefined ? 'null' : text
}

/**
 * Inspect then canonicalize. Fail closed on hostile input.
 * @param {unknown} value
 * @returns {{ ok: true, text: string, digest: string } | { ok: false, reason: string }}
 */
export function canonicalize(value) {
  try {
    const inspected = inspectValue(value, { root: false })
    if (!inspected.ok) return { ok: false, reason: inspected.reason }
    const text = canonicalizeUnsafe(inspected.value)
    if (typeof text !== 'string') return { ok: false, reason: 'canonicalize_failed' }
    return { ok: true, text, digest: sha256Hex(text) }
  } catch {
    return { ok: false, reason: 'canonicalize_failed' }
  }
}
