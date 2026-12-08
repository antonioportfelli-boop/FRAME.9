/**
 * nx-bridge audit service: the public, append-only, hash-chained audit log for
 * GitHub / Netlify / OpenAI client calls and webhook receipts.
 *
 * Guarantees:
 *  - Every public method returns a frozen BUILD-NX result envelope and never throws.
 *  - `operational` is always false. Mutating history (delete, rewrite, truncate,
 *    purge) and every live side effect (deploy, merge, push, enable, ...) is denied
 *    with `denied_side_effect`, and the denial itself is logged as a `deny` entry.
 *  - Appends are serialized through one FIFO queue, so concurrent callers can never
 *    fork the chain, even with an async sink.
 *  - Payloads are redacted before hashing and the final canonical entry is scanned
 *    again; an entry that still contains a secret shape is refused, never written.
 *  - Time comes only from the injected clock; regressions fail closed by default.
 *  - No network, no env reads, no filesystem access except through an injected sink.
 */
import { canonicalize, envelope, failClosed, ok, rejected } from '../_common/integration-api.mjs'
import { isReceiptShape, receiptDigest } from '../_common/receipt-digest.mjs'
import { ENVELOPE_REASONS as E, SNAPSHOT_REASONS as S, VALIDATION_REASONS as V } from './reason-codes.mjs'
import { validateAuditInput, SIDE_EFFECT_RE, CODE_RE, OPERATION_RE, REPO_RE, SITE_ID_RE, REQUEST_ID_RE } from './taxonomy.mjs'
import { redact, isSecretLike, scanSerialized } from './redaction.mjs'
import { createSystemClock, readClock, applyMonotonic, CLOCK_POLICIES } from './clock.mjs'
import { createSerialQueue } from './serial-queue.mjs'
import { GENESIS_ANCHOR, buildEntry, entryShapeError, isValidAnchor, verifyChain } from './chain.mjs'
import { buildRepairReport } from './repair.mjs'
import { normalizeFilter, paginate } from './filters.mjs'
import { exportSnapshot as exportSnap, validateSnapshot, parseSnapshotJson } from './snapshot.mjs'
import { buildEntryProof, buildReceiptProof, entriesRoot } from './receipt-proof.mjs'
import { createMemorySink } from './sinks/memory-sink.mjs'
import { utf8Length } from './sinks/rotation.mjs'

export const SERVICE_DEFAULTS = Object.freeze({
  defaultActor: 'nx',
  clockPolicy: 'reject',
  maxPayloadBytes: 64 * 1024,
  maxPayloadDepth: 32,
})

/** History-mutating methods that exist only to deny (and log the attempt). */
export const DENIED_AUDIT_METHODS = Object.freeze([
  'deleteEntry',
  'rewriteEntry',
  'truncate',
  'purge',
  'rewriteHistory',
  'setOperational',
  'enableIntegration',
])

const AUDIT_ACTOR = 'nx-audit'

function snake(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
}

function rejectWith(reasons, extra = {}) {
  return rejected(E.malformedInput, { ...extra, output: { reasons: [...reasons] } })
}

function failWith(reason, details, extra = {}) {
  return envelope({
    status: 'fail_closed',
    action: 'deny',
    output: details ?? null,
    receipt: null,
    reason,
    seed: extra.seed ?? '',
    requestId: extra.requestId ?? '',
  })
}

function sanitizeCode(code) {
  const c = String(code ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  return CODE_RE.test(c) ? c : 'unknown'
}

function sanitizeOperation(op) {
  return typeof op === 'string' && OPERATION_RE.test(op) ? op : 'unknown'
}

/**
 * Create an audit service. Options (all optional):
 *   sink            injected sink (default createMemorySink())
 *   clock           injected clock with now(): ms (default system clock)
 *   seed            repro seed echoed in envelopes
 *   defaultActor    actor used when an append omits one (default 'nx')
 *   clockPolicy     'reject' (default) | 'clamp'
 *   maxPayloadBytes max canonical bytes of a redacted payload (default 65536)
 *   maxPayloadDepth max nesting depth of a raw payload (default 32)
 *   redaction       options forwarded to the redaction engine (limits only)
 *   anchor          { seq, digest } the first entry links to (default genesis)
 */
export function createAuditService(options = {}) {
  const o = options && typeof options === 'object' ? options : {}
  const sink = o.sink && typeof o.sink.append === 'function' && typeof o.sink.list === 'function' ? o.sink : createMemorySink()
  const clock = o.clock ?? createSystemClock()
  const seed = typeof o.seed === 'string' ? o.seed : ''
  const defaultActor = typeof o.defaultActor === 'string' ? o.defaultActor : SERVICE_DEFAULTS.defaultActor
  const clockPolicy = CLOCK_POLICIES.includes(o.clockPolicy) ? o.clockPolicy : SERVICE_DEFAULTS.clockPolicy
  const maxPayloadBytes = Number.isSafeInteger(o.maxPayloadBytes) && o.maxPayloadBytes > 0 ? o.maxPayloadBytes : SERVICE_DEFAULTS.maxPayloadBytes
  const maxPayloadDepth = Number.isSafeInteger(o.maxPayloadDepth) && o.maxPayloadDepth > 0 ? o.maxPayloadDepth : SERVICE_DEFAULTS.maxPayloadDepth
  const redactionOptions = o.redaction && typeof o.redaction === 'object' ? { ...o.redaction } : {}
  let anchor = isValidAnchor(o.anchor) ? { seq: o.anchor.seq, digest: o.anchor.digest } : { ...GENESIS_ANCHOR }
  const queue = createSerialQueue()

  let openState = null // { ok, reason, verdict }

  async function ensureOpen() {
    if (openState) return openState
    if (typeof sink.open === 'function') {
      let res
      try {
        res = await sink.open()
      } catch {
        res = { ok: false, reason: E.sinkError }
      }
      if (!res || !res.ok) {
        // Not cached: a later call may retry once the sink is healthy.
        return { ok: false, reason: res?.reason ?? E.sinkError, verdict: null }
      }
    }
    const verdict = verifyChain(sink.list(), { anchor })
    openState = { ok: true, reason: 'ok', verdict }
    return openState
  }

  function entries() {
    return sink.list()
  }

  function lastEntry() {
    const all = entries()
    return all.length ? all[all.length - 1] : null
  }

  /** Run `fn` serialized; convert any unexpected throw into internal_error. */
  function serial(fn, extra = {}) {
    return queue.run(async () => {
      try {
        return await fn()
      } catch {
        return failClosed(E.internalError, extra)
      }
    })
  }

  async function appendUnlocked(input) {
    const extra = { requestId: typeof input?.requestId === 'string' ? input.requestId : '', seed }
    const state = await ensureOpen()
    if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, extra)
    if (!state.verdict.ok) return failWith(E.chainBroken, { breakAt: state.verdict.breakAt, reason: state.verdict.reason }, extra)
    const v = validateAuditInput(input, { defaultActor, maxPayloadDepth })
    if (!v.ok) return rejectWith(v.reasons, extra)
    const n = v.normalized
    const indexReasons = []
    if (isSecretLike(n.actor)) indexReasons.push(V.actorInvalid)
    if (n.requestId && isSecretLike(n.requestId)) indexReasons.push(V.requestIdInvalid)
    if (n.repo && isSecretLike(n.repo)) indexReasons.push(V.repoInvalid)
    if (indexReasons.length) return rejectWith(indexReasons, { seed })
    const red = redact(n.payload, redactionOptions)
    if (utf8Length(canonicalize(red.value)) > maxPayloadBytes) return rejectWith([V.payloadTooLarge], extra)
    const prev = lastEntry()
    if (prev && entryShapeError(prev)) return failWith(E.chainBroken, { breakAt: prev?.seq ?? 0, reason: 'malformed_entry' }, extra)
    const reading = applyMonotonic(readClock(clock), prev?.ts, clockPolicy)
    if (!reading.ok) return failClosed(reading.reason, extra)
    const entry = buildEntry({
      seq: prev ? prev.seq + 1 : anchor.seq + 1,
      prevDigest: prev ? prev.digest : anchor.digest,
      ts: reading.ts,
      actor: n.actor,
      kind: n.kind,
      ctx: { requestId: n.requestId, repo: n.repo, siteId: n.siteId, receiptDigest: n.receiptDigest },
      data: red.value,
    })
    if (scanSerialized(canonicalize(entry)).length > 0) return failClosed(E.secretDetected, extra)
    try {
      await sink.append(entry)
    } catch (err) {
      return failWith(E.sinkError, { reasons: [typeof err?.code === 'string' ? err.code : 'sink_write_failed'] }, extra)
    }
    return ok(
      'read',
      {
        entry,
        seq: entry.seq,
        redactions: red.redactions.map((r) => ({ path: r.path, rule: r.rule })),
        truncated: red.truncated,
        clamped: Boolean(reading.clamped),
      },
      extra,
    )
  }

  /** Append one event. Resolves to an envelope; output `{ entry, seq, redactions, truncated, clamped }`. */
  function append(input) {
    return serial(() => appendUnlocked(input), { seed })
  }

  /** Log a webhook receipt (kind `webhook`) and bind its shared receipt digest. */
  function appendReceipt(receipt, { actor, requestId } = {}) {
    return serial(async () => {
      if (!isReceiptShape(receipt)) return rejectWith([V.receiptInvalid], { seed })
      const digest = receiptDigest(receipt)
      const rid = requestId ?? (typeof receipt.requestId === 'string' && REQUEST_ID_RE.test(receipt.requestId) ? receipt.requestId : undefined)
      return appendUnlocked({
        kind: 'webhook',
        actor,
        requestId: rid,
        repo: typeof receipt.repo === 'string' && REPO_RE.test(receipt.repo) ? receipt.repo : undefined,
        siteId: typeof receipt.siteId === 'string' && SITE_ID_RE.test(receipt.siteId) ? receipt.siteId : undefined,
        receiptDigest: digest,
        payload: {
          source: receipt.source,
          type: receipt.type,
          receiptId: receipt.id,
          status: receipt.status,
          action: receipt.action,
          nonce: receipt.nonce,
          ref: receipt.ref ?? null,
          deployId: receipt.deployId ?? null,
          previewUrl: receipt.previewUrl ?? null,
          receiptTs: receipt.ts,
          payloadRedacted: receipt.payloadRedacted,
        },
      })
    })
  }

  /**
   * Log the outcome of a client call from its result envelope. Maps:
   *   reason 'mock'                -> kind mock
   *   reason 'denied_side_effect'  -> kind deny
   *   status 'ok'                  -> kind client_call
   *   anything else                -> kind error
   */
  function recordResult(result, meta = {}) {
    return serial(async () => {
      if (!result || typeof result !== 'object' || result.operational !== false || typeof result.status !== 'string') {
        return rejectWith([V.envelopeInvalid], { seed })
      }
      const m = meta && typeof meta === 'object' ? meta : {}
      const source = m.source
      const operation = sanitizeOperation(m.operation)
      const rDigest = isReceiptShape(result.receipt) ? receiptDigest(result.receipt) : undefined
      const base = {
        actor: m.actor,
        requestId: m.requestId,
        repo: m.repo,
        siteId: m.siteId,
        receiptDigest: rDigest,
      }
      const common = { envelopeDigest: result.digest, envelopeStatus: result.status, envelopeAction: result.action }
      if (result.reason === 'mock') {
        return appendUnlocked({ ...base, kind: 'mock', payload: { ...common, source, seed: String(result.repro?.seed ?? ''), operation } })
      }
      if (result.reason === 'denied_side_effect') {
        const se = typeof m.sideEffect === 'string' && SIDE_EFFECT_RE.test(m.sideEffect) ? m.sideEffect : snake(operation)
        return appendUnlocked({ ...base, kind: 'deny', payload: { ...common, sideEffect: se, reason: 'denied_side_effect', source } })
      }
      if (result.status === 'ok') {
        const payload = { ...common, source, operation, reason: sanitizeCode(result.reason) }
        if (m.method !== undefined) payload.method = m.method
        if (m.httpStatus !== undefined) payload.httpStatus = m.httpStatus
        if (m.durationMs !== undefined) payload.durationMs = m.durationMs
        return appendUnlocked({ ...base, kind: 'client_call', payload })
      }
      return appendUnlocked({ ...base, kind: 'error', payload: { ...common, code: sanitizeCode(result.reason), source, operation } })
    })
  }

  /** Verify the stored chain. ok when intact; reject/chain_broken with the verdict otherwise. */
  function verify() {
    return serial(async () => {
      const state = await ensureOpen()
      if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, { seed })
      const v = verifyChain(entries(), { anchor })
      const out = { ok: v.ok, breakAt: v.breakAt, index: v.index, reason: v.reason, length: v.length, head: v.head }
      return v.ok ? ok('read', out, { seed }) : rejected(E.chainBroken, { action: 'read', output: out, seed })
    })
  }

  /** Diagnose the chain without modifying it. Output is the frozen repair report. */
  function repairReport() {
    return serial(async () => {
      const state = await ensureOpen()
      if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, { seed })
      const reading = readClock(clock)
      return ok('read', buildRepairReport(entries(), { anchor, generatedAt: reading.ok ? reading.ts : null }), { seed })
    })
  }

  /** Query with the query language plus filters. Output `{ entries, nextCursor, scanned }`. */
  function query(q, opts = {}) {
    return serial(async () => {
      const state = await ensureOpen()
      if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, { seed })
      const f = normalizeFilter({ ...(opts && typeof opts === 'object' ? opts : {}), query: q })
      if (!f.ok) return rejectWith(f.reasons, { seed })
      const page = paginate(entries(), f.filter, opts?.cursor ?? null)
      if (!page.ok) return rejectWith(page.reasons, { seed })
      return ok('read', { entries: page.items, nextCursor: page.nextCursor, scanned: page.scanned }, { seed })
    })
  }

  /** Filters + pagination without a query string. */
  function page(opts = {}) {
    return query(undefined, opts)
  }

  /** Fetch one entry by seq. */
  function get(seq) {
    return serial(async () => {
      const state = await ensureOpen()
      if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, { seed })
      const e = entries().find((x) => x?.seq === seq)
      return e ? ok('read', { entry: e }, { seed }) : rejected(E.notFound, { action: 'read', seed })
    })
  }

  /** Current head `{ seq, digest, merkleRoot, length }`. */
  function head() {
    return serial(async () => {
      const state = await ensureOpen()
      if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, { seed })
      const all = entries()
      const last = all.length ? all[all.length - 1] : null
      return ok(
        'read',
        {
          seq: last?.seq ?? anchor.seq,
          digest: last?.digest ?? anchor.digest,
          merkleRoot: entriesRoot(all),
          length: all.length,
          anchor: { ...anchor },
        },
        { seed },
      )
    })
  }

  /** Export a verified snapshot of `[fromSeq, toSeq]`. */
  function exportSnapshot(range = {}) {
    return serial(async () => {
      const state = await ensureOpen()
      if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, { seed })
      const reading = readClock(clock)
      const r = range && typeof range === 'object' ? range : {}
      const res = exportSnap(entries(), { fromSeq: r.fromSeq, toSeq: r.toSeq, anchor, createdAt: reading.ok ? reading.ts : null })
      return res.ok ? ok('read', { snapshot: res.snapshot }, { seed }) : rejectWith([res.reason], { seed })
    })
  }

  /**
   * Import a snapshot (object or JSON text). Into an empty log: any valid snapshot,
   * and the log adopts its anchor. Into a non-empty log: only a snapshot whose
   * anchor equals the current head (pure continuation). Never rewrites entries.
   */
  function importSnapshot(input) {
    return serial(async () => {
      const state = await ensureOpen()
      if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, { seed })
      let snap = input
      if (typeof input === 'string') {
        const parsed = parseSnapshotJson(input)
        if (!parsed.ok) return rejectWith([parsed.reason], { seed })
        snap = parsed.snapshot
      }
      const v = validateSnapshot(snap)
      if (!v.ok) return rejectWith([v.reason], { seed })
      const all = entries()
      if (all.length > 0) {
        const last = all[all.length - 1]
        if (snap.anchor.seq !== last.seq || snap.anchor.digest !== last.digest) return rejectWith([S.anchorMismatch], { seed })
      } else if (snap.anchor.seq !== anchor.seq || snap.anchor.digest !== anchor.digest) {
        if (anchor.seq !== 0) return rejectWith([S.anchorMismatch], { seed })
        anchor = { seq: snap.anchor.seq, digest: snap.anchor.digest }
      }
      let imported = 0
      for (const e of snap.entries) {
        try {
          await sink.append(e)
          imported++
        } catch (err) {
          return failWith(E.sinkError, { imported, reasons: [typeof err?.code === 'string' ? err.code : 'sink_write_failed'] }, { seed })
        }
      }
      openState = { ok: true, reason: 'ok', verdict: verifyChain(entries(), { anchor }) }
      return ok('read', { imported, head: { ...snap.head } }, { seed })
    })
  }

  /** Receipt inclusion proof (receipt object or its hex digest). */
  function proveReceipt(receiptOrDigest) {
    return serial(async () => {
      const state = await ensureOpen()
      if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, { seed })
      const res = buildReceiptProof(entries(), receiptOrDigest)
      return res.ok ? ok('read', { proof: res.proof }, { seed }) : rejectWith([res.reason], { seed })
    })
  }

  /** Entry inclusion proof by seq. */
  function proveEntry(seq) {
    return serial(async () => {
      const state = await ensureOpen()
      if (!state.ok) return failWith(E.sinkError, { reasons: [state.reason] }, { seed })
      const res = buildEntryProof(entries(), seq)
      return res.ok ? ok('read', { proof: res.proof }, { seed }) : rejectWith([res.reason], { seed })
    })
  }

  /** Counters for operators. */
  function stats() {
    return serial(async () => {
      const sinkStats = typeof sink.stats === 'function' ? sink.stats() : { kind: 'custom', entries: entries().length }
      return ok('read', { operational: false, entries: entries().length, sink: sinkStats, queue: queue.stats(), clockPolicy }, { seed })
    })
  }

  /**
   * Any live side effect. Always denied this wave, regardless of
   * `humanApproved` or token presence; the attempt is logged as a `deny` entry.
   */
  function requestSideEffect(name) {
    return serial(async () => {
      const se = typeof name === 'string' && SIDE_EFFECT_RE.test(name) ? name : null
      if (se) {
        await appendUnlocked({ kind: 'deny', actor: AUDIT_ACTOR, payload: { sideEffect: se, reason: 'denied_side_effect' } })
        return failClosed(E.deniedSideEffect, { seed })
      }
      return failWith(E.deniedSideEffect, { reasons: [V.sideEffectNameInvalid] }, { seed })
    })
  }

  const denied = {}
  for (const method of DENIED_AUDIT_METHODS) {
    denied[method] = () =>
      serial(async () => {
        await appendUnlocked({
          kind: 'deny',
          actor: AUDIT_ACTOR,
          payload: { sideEffect: `audit.${snake(method)}`, reason: 'denied_side_effect' },
        })
        return failClosed(E.deniedSideEffect, { seed })
      })
  }

  return Object.freeze({
    operational: false,
    append,
    appendReceipt,
    recordResult,
    verify,
    repairReport,
    query,
    page,
    get,
    head,
    exportSnapshot,
    importSnapshot,
    proveReceipt,
    proveEntry,
    stats,
    requestSideEffect,
    idle: () => queue.idle(),
    ...denied,
  })
}
