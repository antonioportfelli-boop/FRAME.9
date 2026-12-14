/** Append-only, hash-chained audit log with automatic redaction. Injected sink. */
import { canonicalize, failClosed, ok, redactValue, sha256Hex } from './integration-api.mjs'

const ZERO = '0'.repeat(64)
export const AUDIT_KINDS = Object.freeze(['client_call', 'webhook', 'deny', 'mock', 'error'])

export function createAuditLog({ sink } = {}) {
  const mem = Array.isArray(sink?.entries) ? sink.entries : []
  const store = sink && typeof sink.append === 'function' ? sink : {
    entries: mem,
    append(entry) {
      mem.push(entry)
    },
    list() {
      return mem.slice()
    },
  }

  function last() {
    const all = store.list()
    return all.length ? all[all.length - 1] : null
  }

  function append({ ts, actor, kind, payload, requestId, seed } = {}) {
    if (!AUDIT_KINDS.includes(kind)) return failClosed('malformed_input', { requestId, seed })
    const prev = last()
    const seq = (prev?.seq ?? 0) + 1
    const prevDigest = prev?.digest ?? ZERO
    const payloadRedacted = redactValue(payload ?? {})
    const entry = {
      seq,
      ts: ts || new Date().toISOString(),
      actor: actor || 'nx',
      kind,
      requestId: requestId ?? '',
      payloadRedacted,
      prevDigest,
    }
    entry.digest = sha256Hex(canonicalize({ seq, prevDigest, ts: entry.ts, actor: entry.actor, kind, payloadRedacted }))
    store.append(Object.freeze(entry))
    return ok('read', { entry, seq }, { requestId, seed })
  }

  function verifyChain() {
    const all = store.list()
    let prevDigest = ZERO
    for (const entry of all) {
      if (!entry || entry.prevDigest !== prevDigest) return { ok: false, breakAt: entry?.seq ?? 0 }
      const expected = sha256Hex(
        canonicalize({
          seq: entry.seq,
          prevDigest,
          ts: entry.ts,
          actor: entry.actor,
          kind: entry.kind,
          payloadRedacted: entry.payloadRedacted,
        }),
      )
      if (expected !== entry.digest) return { ok: false, breakAt: entry.seq }
      prevDigest = entry.digest
    }
    return { ok: true, breakAt: 0, length: all.length }
  }

  return Object.freeze({
    append,
    verifyChain,
    list: () => store.list().slice(),
    length: () => store.list().length,
  })
}
