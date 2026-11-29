/**
 * Append-only hash-chained audit log.
 * Payloads are redacted before hashing. verify() detects bitflip, splice,
 * reorder, deletion, and wrong head. Never throws. operational is always false.
 */
import { inspectRequest, inspectValue, isPlainArray, isProxyValue, deepFreeze } from '../policy/inspect.mjs'
import { redact } from '../policy/secrets.mjs'
import { canonicalize, GENESIS_HASH, sha256Hex } from './canonicalize.mjs'
import { createMemorySink, wrapSink } from './sink.mjs'

/**
 * @typedef {object} AuditEntry
 * @property {false} operational
 * @property {number} seq
 * @property {string} prevHash
 * @property {string} hash
 * @property {number} at
 * @property {string} kind
 * @property {unknown} payload
 */

/**
 * @typedef {object} AuditReceipt
 * @property {false} operational
 * @property {boolean} ok
 * @property {string} reason
 * @property {AuditEntry|null} entry
 * @property {string} head
 */

/**
 * @typedef {object} VerifyResult
 * @property {false} operational
 * @property {boolean} ok
 * @property {string|null} reason
 * @property {number} length
 * @property {string} head
 * @property {number|null} brokenAt
 */

function receipt(ok, reason, entry, head) {
  return deepFreeze({
    operational: false,
    ok,
    reason,
    entry: entry ?? null,
    head: head ?? GENESIS_HASH,
  })
}

function verifyResult(ok, reason, length, head, brokenAt) {
  return deepFreeze({
    operational: false,
    ok,
    reason: ok ? null : reason,
    length,
    head: head ?? GENESIS_HASH,
    brokenAt: ok ? null : brokenAt,
  })
}

function entryHashBody(entry) {
  return {
    seq: entry.seq,
    prevHash: entry.prevHash,
    at: entry.at,
    kind: entry.kind,
    payload: entry.payload,
  }
}

function hashEntry(entry) {
  const canon = canonicalize(entryHashBody(entry))
  if (!canon.ok) return null
  return sha256Hex(canon.text)
}

function safeKind(value) {
  try {
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 128)
    return 'event'
  } catch {
    return 'event'
  }
}

/**
 * @param {{ sink?: import('./sink.mjs').SinkAdapter, now?: () => number }} [options]
 */
export function createAuditLog(options = {}) {
  const sink = wrapSink(options.sink ?? createMemorySink())
  const now =
    typeof options.now === 'function'
      ? options.now
      : () => 0

  const self = {
    sink,
    genesis: GENESIS_HASH,
    append,
    entries,
    head,
    verify,
  }
  return self

  function loadEntries() {
    try {
      const rows = sink.load()
      return Array.isArray(rows) ? rows : []
    } catch {
      return []
    }
  }

  function entries() {
    try {
      return loadEntries().map((row) => deepFreeze(structuredCloneSafe(row)))
    } catch {
      return []
    }
  }

  function head() {
    try {
      const rows = loadEntries()
      if (rows.length === 0) return GENESIS_HASH
      const last = rows[rows.length - 1]
      if (last && typeof last.hash === 'string' && last.hash.length === 64) return last.hash
      return GENESIS_HASH
    } catch {
      return GENESIS_HASH
    }
  }

  /**
   * @param {unknown} event
   * @returns {AuditReceipt}
   */
  function append(event) {
    try {
      return appendInner(event)
    } catch {
      return receipt(false, 'hostile_input', null, head())
    }
  }

  function appendInner(event) {
    const inspected = inspectEvent(event)
    if (!inspected.ok) return receipt(false, inspected.reason, null, head())

    const payload = redact(inspected.payload)
    const kind = inspected.kind
    const rows = loadEntries()
    const prevHash =
      rows.length === 0
        ? GENESIS_HASH
        : typeof rows[rows.length - 1]?.hash === 'string'
          ? rows[rows.length - 1].hash
          : null
    if (prevHash === null) return receipt(false, 'broken_chain', null, head())

    let at
    try {
      at = Number(now())
      if (!Number.isFinite(at)) at = 0
    } catch {
      at = 0
    }

    const draft = {
      operational: false,
      seq: rows.length,
      prevHash,
      at,
      kind,
      payload,
    }
    const hash = hashEntry(draft)
    if (!hash) return receipt(false, 'canonicalize_failed', null, head())

    const entry = deepFreeze({ ...draft, hash })
    const next = rows.concat([entry])
    try {
      sink.save(next)
    } catch {
      return receipt(false, 'sink_write_failed', null, head())
    }
    return receipt(true, 'appended', entry, entry.hash)
  }

  /**
   * @param {unknown} [maybeEntries]
   * @param {{ expectedHead?: string }} [opts]
   * @returns {VerifyResult}
   */
  function verify(maybeEntries, opts) {
    try {
      return verifyInner(maybeEntries, opts)
    } catch {
      return verifyResult(false, 'hostile_input', 0, GENESIS_HASH, 0)
    }
  }

  function verifyInner(maybeEntries, opts) {
    const treatedAsOpts = opts === undefined && isOpts(maybeEntries)
    const options = opts ?? (treatedAsOpts ? maybeEntries : undefined)
    const source = treatedAsOpts || maybeEntries === undefined ? loadEntries() : maybeEntries
    if (isProxyValue(source) || !isPlainArray(source)) {
      return verifyResult(false, 'non_plain_chain', 0, GENESIS_HASH, 0)
    }

    if (source.length === 0) {
      const expected = options && typeof options.expectedHead === 'string' ? options.expectedHead : null
      if (expected !== null && expected !== GENESIS_HASH) {
        return verifyResult(false, 'wrong_head', 0, GENESIS_HASH, 0)
      }
      return verifyResult(true, null, 0, GENESIS_HASH, null)
    }

    let prevHash = GENESIS_HASH
    let lastHash = GENESIS_HASH
    for (let i = 0; i < source.length; i++) {
      const row = source[i]
      const checked = inspectValue(row, { root: true })
      if (!checked.ok || !row || typeof row !== 'object') {
        return verifyResult(false, 'hostile_entry', i, lastHash, i)
      }
      if (row.operational !== false) {
        return verifyResult(false, 'operational_flag', i, lastHash, i)
      }
      if (row.seq !== i) {
        return verifyResult(false, 'seq_gap', i, lastHash, i)
      }
      if (row.prevHash !== prevHash) {
        return verifyResult(false, i === 0 ? 'wrong_genesis' : 'broken_chain', i, lastHash, i)
      }
      const expectedHash = hashEntry(row)
      if (!expectedHash || row.hash !== expectedHash) {
        return verifyResult(false, 'bitflip', i, lastHash, i)
      }
      prevHash = row.hash
      lastHash = row.hash
    }

    const expected = options && typeof options.expectedHead === 'string' ? options.expectedHead : null
    if (expected !== null && expected !== lastHash) {
      return verifyResult(false, 'wrong_head', source.length, lastHash, source.length - 1)
    }
    return verifyResult(true, null, source.length, lastHash, null)
  }
}

function isOpts(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && 'expectedHead' in value
}

function inspectEvent(event) {
  if (event === undefined || event === null) return { ok: false, reason: 'non_plain_request' }
  if (typeof event !== 'object') return { ok: false, reason: 'non_plain_request' }
  if (Array.isArray(event)) return { ok: false, reason: 'array_request' }

  const inspected = inspectRequest(event)
  if (!inspected.ok) return inspected

  const plain = inspected.value
  const kind = safeKind(plain.kind ?? plain.type ?? 'event')
  const payloadSource =
    Object.prototype.hasOwnProperty.call(plain, 'payload') && plain.payload !== undefined
      ? plain.payload
      : stripKind(plain)
  const payloadInspect = inspectValue(payloadSource, { root: false })
  if (!payloadInspect.ok) return payloadInspect
  return { ok: true, kind, payload: payloadInspect.value }
}

function stripKind(plain) {
  const out = { ...plain }
  delete out.kind
  delete out.type
  return out
}

function structuredCloneSafe(value) {
  try {
    if (typeof structuredClone === 'function') return structuredClone(value)
  } catch {
    /* fall through */
  }
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return value
  }
}

export { GENESIS_HASH }
