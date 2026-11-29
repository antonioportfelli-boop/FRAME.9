/**
 * Evidence bundles: canonicalized items + citations + scientific section, each sealed into a
 * SHA-256 hash-linked receipt chain. verifyBundle() fails closed on anything it cannot prove.
 * Exported functions never throw.
 */
import { canonicalize, sha256Hex } from './api.mjs'
import { BudgetExceeded, unlimitedMeter } from './budget.mjs'
import { hasOnlyKeys, isNonEmptyString, isPlainObject, toPlainData } from './safe.mjs'

export const BUNDLE_SCHEMA = 'kratt-evidence-bundle/v1'
export const ITEM_KINDS = Object.freeze(['observation', 'measurement', 'document', 'dataset', 'computation', 'testimony'])
export const GENESIS = '0'.repeat(64)
export const MAX_ITEMS = 256
export const MAX_CITATIONS = 512

const HEX64 = /^[0-9a-f]{64}$/
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const BUNDLE_KEYS = ['schema', 'items', 'citations', 'scientific', 'receipts', 'rootDigest', 'bundleDigest']
const ITEM_KEYS = ['id', 'kind', 'content', 'provenance', 'sha256']
const PROVENANCE_KEYS = ['source', 'locator', 'collectedBy']
const CITATION_KEYS = ['id', 'itemId', 'source', 'locator', 'quoted']
const RECEIPT_KEYS = ['index', 'kind', 'ref', 'digest', 'prev', 'hash']

const hashOf = (value, meter) => {
  meter.tick(1)
  return sha256Hex(canonicalize(value))
}

export function itemDigest(item, meter = unlimitedMeter()) {
  return hashOf({ id: item.id, kind: item.kind, content: item.content, provenance: item.provenance }, meter)
}

export function citationDigest(citation, meter = unlimitedMeter()) {
  const body = { id: citation.id, itemId: citation.itemId, source: citation.source, locator: citation.locator }
  if (typeof citation.quoted === 'string') body.quoted = citation.quoted
  return hashOf(body, meter)
}

export function scientificDigest(scientific, meter = unlimitedMeter()) {
  return hashOf(scientific, meter)
}

export function receiptHash(receipt, meter = unlimitedMeter()) {
  const { index, kind, ref, digest, prev } = receipt
  return hashOf({ index, kind, ref, digest, prev }, meter)
}

export function bundleDigestOf(bundle, meter = unlimitedMeter()) {
  const body = {}
  for (const key of BUNDLE_KEYS) if (key !== 'bundleDigest' && key in bundle) body[key] = bundle[key]
  return hashOf(body, meter)
}

function provenanceErrors(provenance, where) {
  if (!isPlainObject(provenance)) return [`${where}:missing_provenance`]
  const errors = []
  if (!hasOnlyKeys(provenance, PROVENANCE_KEYS)) errors.push(`${where}:provenance_unknown_field`)
  for (const key of PROVENANCE_KEYS) {
    if (!isNonEmptyString(provenance[key])) errors.push(`${where}:provenance_missing_${key}`)
  }
  return errors
}

/** Structural checks shared by build and verify (no digests). */
function itemShapeErrors(item, i, sealed) {
  const where = `item[${i}]`
  if (!isPlainObject(item)) return [`${where}:not_object`]
  const errors = []
  const allowed = sealed ? ITEM_KEYS : ITEM_KEYS.filter((k) => k !== 'sha256')
  if (!hasOnlyKeys(item, allowed)) errors.push(`${where}:unknown_field`)
  if (typeof item.id !== 'string' || !ID.test(item.id)) errors.push(`${where}:bad_id`)
  if (!ITEM_KINDS.includes(item.kind)) errors.push(`${where}:unknown_kind`)
  if (!('content' in item) || item.content === null) errors.push(`${where}:missing_content`)
  errors.push(...provenanceErrors(item.provenance, where))
  if (sealed && (typeof item.sha256 !== 'string' || !HEX64.test(item.sha256))) errors.push(`${where}:bad_sha256`)
  return errors
}

function citationShapeErrors(citation, i, itemIds) {
  const where = `citation[${i}]`
  if (!isPlainObject(citation)) return [`${where}:not_object`]
  const errors = []
  if (!hasOnlyKeys(citation, CITATION_KEYS)) errors.push(`${where}:unknown_field`)
  if (typeof citation.id !== 'string' || !ID.test(citation.id)) errors.push(`${where}:bad_id`)
  if (!isNonEmptyString(citation.source)) errors.push(`${where}:missing_source`)
  if (!isNonEmptyString(citation.locator)) errors.push(`${where}:missing_locator`)
  if ('quoted' in citation && typeof citation.quoted !== 'string') errors.push(`${where}:bad_quoted`)
  if (!itemIds.has(citation.itemId)) errors.push(`${where}:dangling_item`)
  return errors
}

function duplicateErrors(list, label) {
  const seen = new Set()
  const errors = []
  list.forEach((entry, i) => {
    if (!isPlainObject(entry)) return
    if (seen.has(entry.id)) errors.push(`${label}[${i}]:duplicate_id`)
    seen.add(entry.id)
  })
  return errors
}

function collectionErrors(items, citations, scientific, sealed) {
  const errors = []
  if (!Array.isArray(items) || items.length === 0) return ['items:missing']
  if (items.length > MAX_ITEMS) return ['items:too_many']
  if (!Array.isArray(citations)) return ['citations:missing']
  if (citations.length > MAX_CITATIONS) return ['citations:too_many']
  if (!isPlainObject(scientific)) errors.push('scientific:missing')
  items.forEach((item, i) => errors.push(...itemShapeErrors(item, i, sealed)))
  errors.push(...duplicateErrors(items, 'item'))
  const itemIds = new Set(items.filter(isPlainObject).map((item) => item.id))
  citations.forEach((c, i) => errors.push(...citationShapeErrors(c, i, itemIds)))
  errors.push(...duplicateErrors(citations, 'citation'))
  return errors
}

function chainEntries(items, citations, scientific, meter) {
  return [
    ...items.map((item) => ({ kind: 'item', ref: item.id, digest: itemDigest(item, meter) })),
    ...citations.map((c) => ({ kind: 'citation', ref: c.id, digest: citationDigest(c, meter) })),
    { kind: 'scientific', ref: 'scientific', digest: scientificDigest(scientific, meter) },
  ]
}

function guard(fn, internalCode) {
  try {
    return fn()
  } catch (error) {
    if (error instanceof BudgetExceeded) return Object.freeze({ ok: false, errors: Object.freeze(['budget_exceeded']) })
    return Object.freeze({ ok: false, errors: Object.freeze([internalCode]) })
  }
}

/**
 * Seal raw evidence into a bundle. Input: { items:[{id,kind,content,provenance}], citations, scientific }.
 * Returns { ok:true, bundle } or { ok:false, errors }.
 */
export function buildBundle(raw, meter = unlimitedMeter()) {
  return guard(() => {
    const clean = toPlainData(raw)
    if (!clean.ok) return { ok: false, errors: [`malformed:${clean.reason}`] }
    const src = clean.value
    if (!isPlainObject(src) || !hasOnlyKeys(src, ['items', 'citations', 'scientific'])) {
      return { ok: false, errors: ['malformed:bad_shape'] }
    }
    const errors = collectionErrors(src.items, src.citations, src.scientific, false)
    if (errors.length) return { ok: false, errors }
    const items = src.items.map((item) => ({ ...item, sha256: itemDigest(item, meter) }))
    const receipts = []
    let prev = GENESIS
    chainEntries(items, src.citations, src.scientific, meter).forEach((entry, index) => {
      const receipt = { index, kind: entry.kind, ref: entry.ref, digest: entry.digest, prev }
      receipt.hash = receiptHash(receipt, meter)
      receipts.push(receipt)
      prev = receipt.hash
    })
    const bundle = {
      schema: BUNDLE_SCHEMA,
      items,
      citations: src.citations,
      scientific: src.scientific,
      receipts,
      rootDigest: prev,
    }
    bundle.bundleDigest = bundleDigestOf(bundle, meter)
    return { ok: true, bundle }
  }, 'build_internal_error')
}

/**
 * Verify a sealed bundle. Fails closed on: malformed data, unknown fields or kinds, missing
 * provenance, dangling citations, digest mismatches, dropped/reordered/forged receipts, bad root.
 * Returns frozen { ok, errors, bundleDigest|null, rootDigest|null }.
 */
export function verifyBundle(raw, meter = unlimitedMeter()) {
  return guard(() => {
    const clean = toPlainData(raw)
    if (!clean.ok) return Object.freeze({ ok: false, errors: Object.freeze([`malformed:${clean.reason}`]) })
    const b = clean.value
    const fail = (errors) => Object.freeze({ ok: false, errors: Object.freeze(errors), bundleDigest: null, rootDigest: null })
    if (!isPlainObject(b)) return fail(['malformed:not_object'])
    const errors = []
    for (const key of Object.keys(b)) if (!BUNDLE_KEYS.includes(key)) errors.push(`unknown_field:${key}`)
    if (b.schema !== BUNDLE_SCHEMA) errors.push('schema:unsupported')
    errors.push(...collectionErrors(b.items, b.citations, b.scientific, true))
    if (!Array.isArray(b.receipts)) errors.push('receipts:missing')
    if (errors.length) return fail(errors)

    b.items.forEach((item, i) => {
      if (itemDigest(item, meter) !== item.sha256) errors.push(`item[${i}]:digest_mismatch`)
    })
    const expected = chainEntries(b.items, b.citations, b.scientific, meter)
    if (b.receipts.length !== expected.length) errors.push('receipts:count_mismatch')
    let prev = GENESIS
    b.receipts.forEach((r, i) => {
      const where = `receipt[${i}]`
      if (!isPlainObject(r) || !hasOnlyKeys(r, RECEIPT_KEYS)) {
        errors.push(`${where}:malformed`)
        prev = null
        return
      }
      const want = expected[i]
      if (r.index !== i) errors.push(`${where}:bad_index`)
      if (!want || r.kind !== want.kind || r.ref !== want.ref) errors.push(`${where}:unexpected_entry`)
      else if (r.digest !== want.digest) errors.push(`${where}:digest_mismatch`)
      if (r.prev !== prev) errors.push(`${where}:broken_link`)
      if (typeof r.hash !== 'string' || receiptHash(r, meter) !== r.hash) errors.push(`${where}:hash_mismatch`)
      prev = r.hash
    })
    if (b.rootDigest !== prev) errors.push('root:mismatch')
    const recomputed = bundleDigestOf(b, meter)
    if (b.bundleDigest !== recomputed) errors.push('bundle_digest:mismatch')
    if (errors.length) return fail(errors)
    return Object.freeze({ ok: true, errors: Object.freeze([]), bundleDigest: recomputed, rootDigest: prev })
  }, 'verify_internal_error')
}
