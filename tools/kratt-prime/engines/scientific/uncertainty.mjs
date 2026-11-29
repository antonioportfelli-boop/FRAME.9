/** Uncertainty kinds: interval, categorical, qualitative (and none). Bounds are preserved. */

import { isPlainObject, isHostileKey } from './plain.mjs'

const KINDS = new Set(['none', 'interval', 'categorical', 'qualitative'])

function notesOf(value) {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const notes = []
  for (const item of value) {
    if (typeof item !== 'string') return null
    notes.push(item)
  }
  return notes
}

function boundsOf(value) {
  if (value === undefined) return { ok: true, bounds: undefined }
  if (!isPlainObject(value)) return { ok: false, reason: 'uncertainty_bounds_not_object' }
  for (const key of Object.keys(value)) {
    if (isHostileKey(key)) return { ok: false, reason: 'uncertainty_hostile_key' }
    if (key !== 'lo' && key !== 'hi' && key !== 'unit') {
      return { ok: false, reason: 'uncertainty_bounds_unknown_field' }
    }
  }
  const { lo, hi, unit } = value
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    return { ok: false, reason: 'uncertainty_bounds_not_finite' }
  }
  if (lo > hi) return { ok: false, reason: 'uncertainty_bounds_reversed' }
  if (typeof unit !== 'string' || unit.length === 0) {
    return { ok: false, reason: 'uncertainty_bounds_missing_unit' }
  }
  return { ok: true, bounds: { lo, hi, unit } }
}

export function normalizeUncertainty(value) {
  if (value === undefined) {
    return { ok: true, uncertainty: { kind: 'none', notes: ['uncertainty_unspecified'] } }
  }
  if (!isPlainObject(value)) return { ok: false, reason: 'uncertainty_not_object' }
  for (const key of Object.keys(value)) {
    if (isHostileKey(key)) return { ok: false, reason: 'uncertainty_hostile_key' }
  }
  const { kind, notes, bounds, categories } = value
  if (typeof kind !== 'string' || !KINDS.has(kind)) {
    return { ok: false, reason: 'uncertainty_kind_invalid' }
  }
  const parsedNotes = notesOf(notes)
  if (parsedNotes === null) return { ok: false, reason: 'uncertainty_notes_invalid' }
  const parsedBounds = boundsOf(bounds)
  if (!parsedBounds.ok) return parsedBounds

  if (kind === 'interval') {
    if (!parsedBounds.bounds) return { ok: false, reason: 'uncertainty_interval_requires_bounds' }
  }
  if (kind === 'categorical') {
    if (categories !== undefined) {
      if (!Array.isArray(categories) || categories.length === 0) {
        return { ok: false, reason: 'uncertainty_categories_invalid' }
      }
      for (const cat of categories) {
        if (typeof cat !== 'string' || cat.length === 0) {
          return { ok: false, reason: 'uncertainty_categories_invalid' }
        }
      }
    }
  }
  if (kind === 'qualitative' && parsedNotes.length === 0) {
    return { ok: false, reason: 'uncertainty_qualitative_requires_notes' }
  }

  const uncertainty = { kind, notes: parsedNotes }
  if (parsedBounds.bounds) uncertainty.bounds = parsedBounds.bounds
  if (kind === 'categorical' && categories !== undefined) {
    uncertainty.categories = [...categories]
  }
  return { ok: true, uncertainty }
}
