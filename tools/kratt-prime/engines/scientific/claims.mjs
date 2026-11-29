/** Claim records bound to citations and a provenance claim node. */

import { isPlainObject, isHostileKey } from './plain.mjs'
import { bindCitations } from './citations.mjs'

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0 && value.trim().length > 0
}

export function checkClaim(claim, citationById) {
  if (!isPlainObject(claim)) return { ok: false, reason: 'claim_not_object' }
  for (const key of Object.keys(claim)) {
    if (isHostileKey(key)) return { ok: false, reason: 'claim_hostile_key' }
  }
  if (!nonEmptyString(claim.id)) return { ok: false, reason: 'claim_missing_id' }
  if (!nonEmptyString(claim.statement)) return { ok: false, reason: 'claim_missing_statement' }
  if (!nonEmptyString(claim.provenanceId)) return { ok: false, reason: 'claim_missing_provenance' }
  const bound = bindCitations(claim.citationIds, citationById)
  if (!bound.ok) return bound
  return {
    ok: true,
    claim: {
      id: claim.id,
      statement: claim.statement,
      citationIds: bound.citationIds,
      provenanceId: claim.provenanceId,
      citations: bound.citations,
    },
  }
}

export function checkClaimList(list, citationById) {
  if (!Array.isArray(list)) return { ok: false, reason: 'claims_not_array' }
  if (list.length === 0) return { ok: false, reason: 'claims_empty' }
  const byId = new Map()
  const claims = []
  for (const item of list) {
    const checked = checkClaim(item, citationById)
    if (!checked.ok) return checked
    if (byId.has(checked.claim.id)) return { ok: false, reason: 'claim_duplicate_id' }
    byId.set(checked.claim.id, checked.claim)
    claims.push(checked.claim)
  }
  claims.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { ok: true, claims, byId }
}
