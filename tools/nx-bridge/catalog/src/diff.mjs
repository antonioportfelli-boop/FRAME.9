/**
 * Field-level diff between two catalog states (or two catalog versions).
 * Pure and deterministic: ids are sorted, field paths are sorted.
 */
import { canonicalize } from '../_common/integration-api.mjs'
import { asArray, compareScalars, isPlainObject, stableSort } from './util.mjs'
import { allRecords, recordsDigest } from './catalog-state.mjs'

/** Flattens nested objects to `{ 'a.b': value }`. Arrays are compared as whole values. */
export function flatten(value, prefix = '', out = {}) {
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
    if (!keys.length && prefix) out[prefix] = {}
    for (const key of keys) flatten(value[key], prefix ? `${prefix}.${key}` : key, out)
  } else {
    out[prefix] = value
  }
  return out
}

/**
 * Changed fields between two records: [{ path, before, after }], sorted by path.
 * A missing path and an explicit null are treated as equal.
 */
export function diffRecord(before, after) {
  const a = flatten(before ?? {})
  const b = flatten(after ?? {})
  const paths = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
  const changes = []
  for (const path of paths) {
    const va = Object.prototype.hasOwnProperty.call(a, path) ? a[path] : undefined
    const vb = Object.prototype.hasOwnProperty.call(b, path) ? b[path] : undefined
    if (canonicalize(va ?? null) !== canonicalize(vb ?? null)) {
      changes.push(Object.freeze({ path, before: va === undefined ? null : va, after: vb === undefined ? null : vb }))
    }
  }
  return changes
}

/**
 * Diff of two states. Returns
 *   { same, fromDigest, toDigest, added[], removed[], changed[{ id, kind, fields[] }],
 *     summary: { added, removed, changed, unchanged } }
 * `added`/`removed` hold `{ id, kind }` entries.
 */
export function diffStates(from, to) {
  const a = new Map(allRecords(from).map((r) => [r.id, r]))
  const b = new Map(allRecords(to).map((r) => [r.id, r]))
  const byId = (x, y) => compareScalars(x.id, y.id, { caseInsensitive: false })
  const added = []
  const removed = []
  const changed = []
  let unchanged = 0
  for (const [id, rec] of b) if (!a.has(id)) added.push(Object.freeze({ id, kind: rec.kind }))
  for (const [id, rec] of a) {
    if (!b.has(id)) {
      removed.push(Object.freeze({ id, kind: rec.kind }))
      continue
    }
    const fields = diffRecord(rec, b.get(id))
    if (fields.length) changed.push(Object.freeze({ id, kind: rec.kind, fields: Object.freeze(fields) }))
    else unchanged++
  }
  const fromDigest = recordsDigest(from)
  const toDigest = recordsDigest(to)
  return Object.freeze({
    same: fromDigest === toDigest,
    fromDigest,
    toDigest,
    added: Object.freeze(stableSort(added, byId)),
    removed: Object.freeze(stableSort(removed, byId)),
    changed: Object.freeze(stableSort(changed, byId)),
    summary: Object.freeze({ added: added.length, removed: removed.length, changed: changed.length, unchanged }),
  })
}

function show(v) {
  if (v === null || v === undefined) return '∅'
  if (typeof v === 'string') return JSON.stringify(v)
  return canonicalize(v)
}

/**
 * Renders a diff as stable, human-readable lines, e.g. for a PR body:
 *   + repo:owner/name
 *   - site:<id>
 *   ~ repo:owner/name workTarget.sha "abc…" -> "def…"
 */
export function formatDiff(diff, { maxFieldsPerRecord = 20 } = {}) {
  if (!diff || typeof diff !== 'object') return []
  const lines = []
  for (const a of asArray(diff.added)) lines.push(`+ ${a.id}`)
  for (const r of asArray(diff.removed)) lines.push(`- ${r.id}`)
  for (const c of asArray(diff.changed)) {
    const fields = asArray(c.fields)
    for (const f of fields.slice(0, maxFieldsPerRecord)) lines.push(`~ ${c.id} ${f.path} ${show(f.before)} -> ${show(f.after)}`)
    if (fields.length > maxFieldsPerRecord) lines.push(`~ ${c.id} (+${fields.length - maxFieldsPerRecord} more fields)`)
  }
  return lines
}

/** True when the diff touches a policy-relevant field (targetPolicy, policyLocked, workTarget, autoDeploy). */
export function touchesPolicy(diff) {
  const sensitive = /^(targetPolicy|policyLocked|wave|workTarget(\..+)?|autoDeploy|deployMode|siteId)$/
  if (asArray(diff?.removed).some((r) => r.kind === 'repo' || r.kind === 'binding')) return true
  if (asArray(diff?.added).some((r) => r.kind === 'binding')) return true
  return asArray(diff?.changed).some((c) => asArray(c.fields).some((f) => sensitive.test(f.path)))
}
