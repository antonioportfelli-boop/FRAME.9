/**
 * Snapshot validation and application.
 *
 * A snapshot is how the catalog is updated: an injected, already-collected
 * document (fixture, refresh proposal, or operator edit), never a live scrape.
 *
 *   {
 *     format: 'nx-catalog-snapshot/v1',
 *     snapshotId: string, surveyedAt: ISO-8601, source?: string,
 *     mode?: 'replace' | 'merge'           (default 'replace'),
 *     repos?: [], sites?: [], models?: [], bindings?: [],
 *     remove?: [recordId]                  (merge mode only)
 *   }
 *
 * `planSnapshot(current, snapshot)` returns `{ ok, reason, state, errors, warnings }`
 * without mutating anything. Errors leave the current catalog untouched.
 */
import { asArray, isPlainObject } from './util.mjs'
import { normalizeMany } from './records.mjs'
import { buildState, recordsDigest, withRecords, getById } from './catalog-state.mjs'
import { checkIntegrity } from './integrity.mjs'
import { isDoNotTarget } from './policy.mjs'
import { isIsoTimestamp } from './validate.mjs'

export const SNAPSHOT_FORMAT = 'nx-catalog-snapshot/v1'
export const SNAPSHOT_MODES = Object.freeze(['replace', 'merge'])
const SNAPSHOT_KEYS = new Set(['format', 'snapshotId', 'surveyedAt', 'source', 'mode', 'repos', 'sites', 'models', 'bindings', 'remove'])

function err(field, code, message) {
  return Object.freeze({ field, code, message })
}

function result(ok, reason, extra = {}) {
  return Object.freeze({
    ok,
    reason,
    state: extra.state ?? null,
    errors: Object.freeze(asArray(extra.errors)),
    warnings: Object.freeze(asArray(extra.warnings)),
    changed: Boolean(extra.changed),
  })
}

/**
 * Structural validation and record normalization. Does not look at the
 * current catalog. Returns `{ ok, errors, header, records, remove }`.
 */
export function parseSnapshot(snapshot) {
  const errors = []
  if (!isPlainObject(snapshot)) {
    return { ok: false, errors: [err('', 'malformed_input', 'snapshot must be an object')], header: null, records: [], remove: [] }
  }
  for (const key of Object.keys(snapshot)) {
    if (!SNAPSHOT_KEYS.has(key)) errors.push(err(key, 'unknown_field', `unknown snapshot field ${key}`))
  }
  if (snapshot.format !== SNAPSHOT_FORMAT) errors.push(err('format', 'unsupported_format', `format must be ${SNAPSHOT_FORMAT}`))
  const snapshotId = typeof snapshot.snapshotId === 'string' ? snapshot.snapshotId.trim() : ''
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(snapshotId)) errors.push(err('snapshotId', 'format', 'snapshotId must be 1-128 safe characters'))
  if (!isIsoTimestamp(snapshot.surveyedAt)) errors.push(err('surveyedAt', 'format', 'surveyedAt must be ISO-8601 with zone'))
  const mode = snapshot.mode ?? 'replace'
  if (!SNAPSHOT_MODES.includes(mode)) errors.push(err('mode', 'enum', 'mode must be replace or merge'))
  const source = typeof snapshot.source === 'string' && snapshot.source.trim() ? snapshot.source.trim() : 'snapshot'

  const records = []
  for (const kind of ['repo', 'site', 'model', 'binding']) {
    const key = `${kind}s`
    if (snapshot[key] === undefined) continue
    if (!Array.isArray(snapshot[key])) {
      errors.push(err(key, 'type', `${key} must be an array`))
      continue
    }
    const res = normalizeMany(kind, snapshot[key])
    records.push(...res.records)
    for (const e of res.errors) errors.push(e)
  }

  const seen = new Map()
  for (const r of records) {
    const key = r.kind === 'repo' ? `repo:${r.fullName.toLowerCase()}` : r.id
    if (seen.has(key)) errors.push(err(r.id, 'duplicate_id', `duplicate record ${r.id}`))
    seen.set(key, r)
  }

  const remove = []
  if (snapshot.remove !== undefined) {
    if (!Array.isArray(snapshot.remove)) errors.push(err('remove', 'type', 'remove must be an array of record ids'))
    else {
      if (mode !== 'merge') errors.push(err('remove', 'policy', 'remove is only valid in merge mode'))
      for (const id of snapshot.remove) {
        if (typeof id !== 'string' || !/^(repo|site|model|binding):.+/.test(id)) errors.push(err('remove', 'format', `bad record id ${String(id)}`))
        else remove.push(id)
      }
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    header: { snapshotId, surveyedAt: snapshot.surveyedAt ?? null, source, mode },
    records,
    remove,
  }
}

/**
 * Policy gates between the current catalog and an incoming record set:
 *  - a locked do-not-target repo cannot be relaxed or removed (policy_locked)
 *  - any repo on the static do-not-target list must stay do_not_target
 */
function policyErrors(current, nextState, records, remove) {
  const errors = []
  for (const r of records) {
    if (r.kind !== 'repo') continue
    if (isDoNotTarget(r.fullName) && r.targetPolicy !== 'do_not_target') {
      errors.push(err(r.id, 'policy_locked', `${r.fullName} is statically do-not-target`))
    }
  }
  for (const prev of asArray(current?.repos)) {
    if (!prev.policyLocked) continue
    const next = nextState.repos.find((r) => r.fullName.toLowerCase() === prev.fullName.toLowerCase())
    if (!next) {
      errors.push(err(prev.id, 'policy_locked', `locked repo ${prev.fullName} cannot be removed`))
      continue
    }
    if (next.targetPolicy !== prev.targetPolicy || !next.policyLocked) {
      errors.push(err(prev.id, 'policy_locked', `locked repo ${prev.fullName} cannot change targetPolicy or unlock`))
    }
  }
  for (const id of remove) {
    if (!getById(current, id)) errors.push(err(id, 'not_found', `cannot remove unknown record ${id}`))
  }
  return errors
}

/**
 * Plans the application of `snapshot` onto `current`.
 * Options: `allowStale` (default false) to accept an older surveyedAt.
 * Reasons: ok, no_change, invalid_snapshot, policy_locked, stale_snapshot,
 * dangling_reference, duplicate_id, auto_deploy_denied, operational_denied.
 */
export function planSnapshot(current, snapshot, { allowStale = false } = {}) {
  if (!isPlainObject(snapshot)) {
    return result(false, 'malformed_input', { errors: [err('', 'malformed_input', 'snapshot must be an object')] })
  }
  let parsed
  try {
    parsed = parseSnapshot(snapshot)
  } catch {
    return result(false, 'malformed_input', { errors: [err('', 'malformed_input', 'snapshot could not be read')] })
  }
  if (!parsed.ok) return result(false, firstSpecificReason(parsed.errors, 'invalid_snapshot'), { errors: parsed.errors })
  const { header, records, remove } = parsed

  if (current?.surveyedAt && !allowStale && Date.parse(header.surveyedAt) < Date.parse(current.surveyedAt)) {
    return result(false, 'stale_snapshot', {
      errors: [err('surveyedAt', 'stale_snapshot', `snapshot ${header.surveyedAt} is older than catalog ${current.surveyedAt}`)],
    })
  }

  const meta = { snapshotId: header.snapshotId, surveyedAt: header.surveyedAt, source: header.source }
  let nextState
  if (header.mode === 'merge' && current) {
    // Repo ids are case-preserving; drop a same-key repo with different casing before replacing.
    const caseDrops = []
    for (const r of records) {
      if (r.kind !== 'repo') continue
      const prev = asArray(current.repos).find((p) => p.fullName.toLowerCase() === r.fullName.toLowerCase())
      if (prev && prev.id !== r.id) caseDrops.push(prev.id)
    }
    nextState = withRecords(current, records, [...remove, ...caseDrops], meta)
  } else {
    nextState = buildState({
      ...meta,
      repos: records.filter((r) => r.kind === 'repo'),
      sites: records.filter((r) => r.kind === 'site'),
      models: records.filter((r) => r.kind === 'model'),
      bindings: records.filter((r) => r.kind === 'binding'),
    })
  }

  const pErrors = policyErrors(current, nextState, records, remove)
  if (pErrors.length) return result(false, firstSpecificReason(pErrors, 'policy_locked'), { errors: pErrors })

  const integrity = checkIntegrity(nextState)
  if (!integrity.ok) {
    return result(false, firstSpecificReason(integrity.errors, 'invalid_snapshot'), {
      errors: integrity.errors,
      warnings: integrity.warnings,
    })
  }
  const changed = !current || recordsDigest(current) !== recordsDigest(nextState)
  return result(true, changed ? 'ok' : 'no_change', { state: nextState, warnings: integrity.warnings, changed })
}

const SPECIFIC = [
  'policy_locked',
  'auto_deploy_denied',
  'operational_denied',
  'do_not_target',
  'dangling_reference',
  'duplicate_id',
  'unsupported_format',
  'sha_format',
  'not_found',
]

/** Picks the most specific reason code present in `errors`, else `fallback`. */
export function firstSpecificReason(errors, fallback) {
  const codes = new Set(asArray(errors).map((e) => e.code))
  for (const code of SPECIFIC) if (codes.has(code)) return code
  return fallback
}

/** Convenience: build a fresh state from a snapshot (no current catalog). */
export function stateFromSnapshot(snapshot) {
  return planSnapshot(null, snapshot)
}
