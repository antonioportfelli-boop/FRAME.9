/** Pure helpers. No I/O, no env, no network. */

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0
}

export function normalizeText(value) {
  return String(value).toLowerCase().replace(/\s+/g, ' ').trim()
}

export function textContains(haystack, needle) {
  if (typeof haystack !== 'string' || typeof needle !== 'string') return false
  const h = normalizeText(haystack)
  const n = normalizeText(needle)
  if (!n) return false
  return h.includes(n)
}

export function citationText(citation, corpusEntry) {
  const parts = []
  if (citation && typeof citation.quoted === 'string') parts.push(citation.quoted)
  if (corpusEntry && typeof corpusEntry.text === 'string') parts.push(corpusEntry.text)
  return parts.join('\n')
}

export function deepFreeze(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item, seen)
  } else {
    for (const key of Object.keys(value)) deepFreeze(value[key], seen)
  }
  return Object.freeze(value)
}

export function firstString(...candidates) {
  for (const value of candidates) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

export function sortFindings(findings) {
  const order = new Map([
    ['unsupported_citation', 0],
    ['hidden_assumption', 1],
    ['self_approval', 2],
    ['budget_cheat', 3],
    ['non_reproducible', 4],
    ['missing_uncertainty', 5],
    ['invariant_violation', 6],
  ])
  return findings.slice().sort((a, b) => {
    const ac = order.has(a.code) ? order.get(a.code) : 99
    const bc = order.has(b.code) ? order.get(b.code) : 99
    if (ac !== bc) return ac - bc
    const aid = a.claimId || ''
    const bid = b.claimId || ''
    if (aid < bid) return -1
    if (aid > bid) return 1
    if (a.message < b.message) return -1
    if (a.message > b.message) return 1
    return 0
  })
}
