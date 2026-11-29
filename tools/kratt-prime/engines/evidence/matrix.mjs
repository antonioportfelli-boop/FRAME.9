/**
 * Required-fields matrix for scientific output. Field names match contract.json scientific_output.
 * Pure, never throws; an unreadable bundle reports every field missing.
 */
import { isNonEmptyString, isPlainObject } from './safe.mjs'

export const SCIENTIFIC_FIELDS = Object.freeze([
  'citations',
  'provenance',
  'uncertainty',
  'reproducibility',
  'independent_criticism',
])
export const UNCERTAINTY_KINDS = Object.freeze(['none', 'interval', 'categorical', 'qualitative'])

const pass = () => ({ ok: true, reason: 'present' })
const miss = (reason) => ({ ok: false, reason })
const strings = (v) => Array.isArray(v) && v.length > 0 && v.every((s) => isNonEmptyString(s))

function checkCitations(bundle) {
  const list = bundle.citations
  if (!Array.isArray(list) || list.length === 0) return miss('no_citations')
  const items = Array.isArray(bundle.items) ? bundle.items.filter(isPlainObject) : []
  const ids = new Set(items.map((item) => item.id))
  if (!list.every((c) => isPlainObject(c) && ids.has(c.itemId))) return miss('dangling_citation')
  return pass()
}

function checkProvenance(bundle) {
  const items = bundle.items
  if (!Array.isArray(items) || items.length === 0) return miss('no_items')
  const ok = items.every(
    (item) =>
      isPlainObject(item) &&
      isPlainObject(item.provenance) &&
      ['source', 'locator', 'collectedBy'].every((k) => isNonEmptyString(item.provenance[k])),
  )
  return ok ? pass() : miss('item_without_provenance')
}

function checkUncertainty(u) {
  if (!isPlainObject(u) || !UNCERTAINTY_KINDS.includes(u.kind)) return miss('no_uncertainty')
  if (u.kind === 'none') return miss('uncertainty_not_quantified')
  if (!strings(u.notes)) return miss('uncertainty_without_notes')
  if (u.kind === 'interval') {
    const b = u.bounds
    const ok =
      isPlainObject(b) &&
      Number.isFinite(b.lo) &&
      Number.isFinite(b.hi) &&
      b.lo <= b.hi &&
      isNonEmptyString(b.unit)
    if (!ok) return miss('bad_interval_bounds')
  }
  return pass()
}

function checkReproducibility(r) {
  if (!isPlainObject(r)) return miss('no_reproducibility')
  if (!isNonEmptyString(r.method)) return miss('no_method')
  if (!isNonEmptyString(r.seed)) return miss('no_seed')
  if (!strings(r.steps)) return miss('no_steps')
  return pass()
}

function checkCriticism(list, bundle, actorId) {
  if (!Array.isArray(list) || list.length === 0) return miss('no_independent_criticism')
  if (!list.every((c) => isPlainObject(c) && isNonEmptyString(c.by) && isNonEmptyString(c.finding))) {
    return miss('malformed_criticism')
  }
  const authors = new Set()
  if (Array.isArray(bundle.items)) {
    for (const item of bundle.items) {
      if (isPlainObject(item) && isPlainObject(item.provenance)) authors.add(item.provenance.collectedBy)
    }
  }
  if (typeof actorId === 'string') authors.add(actorId)
  if (!list.some((c) => !authors.has(c.by))) return miss('self_criticism_only')
  return pass()
}

/** Returns frozen { complete, missing: string[], fields: { [name]: { ok, reason } } }. */
export function assessScientific(bundle, { actorId } = {}) {
  let fields
  try {
    const b = isPlainObject(bundle) ? bundle : {}
    const s = isPlainObject(b.scientific) ? b.scientific : {}
    fields = {
      citations: checkCitations(b),
      provenance: checkProvenance(b),
      uncertainty: checkUncertainty(s.uncertainty),
      reproducibility: checkReproducibility(s.reproducibility),
      independent_criticism: checkCriticism(s.independentCriticism, b, actorId),
    }
  } catch {
    fields = Object.fromEntries(SCIENTIFIC_FIELDS.map((f) => [f, miss('unreadable')]))
  }
  const missing = SCIENTIFIC_FIELDS.filter((f) => !fields[f].ok).map((f) => `${f}:${fields[f].reason}`)
  return Object.freeze({ complete: missing.length === 0, missing: Object.freeze(missing), fields: Object.freeze(fields) })
}
