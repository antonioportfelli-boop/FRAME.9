/** Citation objects: id, source, locator, optional quoted. Completeness checks only. */

import { isPlainObject, isHostileKey } from './plain.mjs'

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0 && value.trim().length > 0
}

export function checkCitation(cite) {
  if (!isPlainObject(cite)) return { ok: false, reason: 'citation_not_object' }
  for (const key of Object.keys(cite)) {
    if (isHostileKey(key)) return { ok: false, reason: 'citation_hostile_key' }
  }
  const { id, source, locator, quoted } = cite
  if (!nonEmptyString(id)) return { ok: false, reason: 'citation_missing_id' }
  if (!nonEmptyString(source)) return { ok: false, reason: 'citation_missing_source' }
  if (!nonEmptyString(locator)) return { ok: false, reason: 'citation_missing_locator' }
  if (quoted !== undefined && typeof quoted !== 'string') {
    return { ok: false, reason: 'citation_quoted_not_string' }
  }
  const allowed = new Set(['id', 'source', 'locator', 'quoted'])
  for (const key of Object.keys(cite)) {
    if (!allowed.has(key)) return { ok: false, reason: 'citation_unknown_field' }
  }
  const record = { id, source, locator }
  if (quoted !== undefined) record.quoted = quoted
  return { ok: true, citation: record }
}

export function checkCitationList(list) {
  if (!Array.isArray(list)) return { ok: false, reason: 'citations_not_array' }
  const byId = new Map()
  const citations = []
  for (const item of list) {
    const checked = checkCitation(item)
    if (!checked.ok) return checked
    if (byId.has(checked.citation.id)) return { ok: false, reason: 'citation_duplicate_id' }
    byId.set(checked.citation.id, checked.citation)
    citations.push(checked.citation)
  }
  citations.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { ok: true, citations, byId }
}

export function bindCitations(citationIds, byId) {
  if (!Array.isArray(citationIds) || citationIds.length === 0) {
    return { ok: false, reason: 'claim_missing_citations' }
  }
  const bound = []
  const seen = new Set()
  for (const id of citationIds) {
    if (typeof id !== 'string' || id.length === 0) {
      return { ok: false, reason: 'claim_citation_id_invalid' }
    }
    if (seen.has(id)) continue
    const cite = byId.get(id)
    if (!cite) return { ok: false, reason: 'claim_citation_unknown' }
    seen.add(id)
    bound.push(cite)
  }
  if (bound.length === 0) return { ok: false, reason: 'claim_missing_citations' }
  bound.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { ok: true, citations: bound, citationIds: [...seen].sort() }
}
