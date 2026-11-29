/**
 * Dead-letter queue.
 *
 * Events that fail terminally (non-retryable reason, retries exhausted, budget
 * refusal, saga compensation) land here with their reason and attempt history.
 * `requeue` returns the entry for re-ingest only when the terminal reason was
 * transient; non-retryable reasons (403, denied_side_effect, ...) are refused.
 */
import { NEVER_RETRY, reasonInfo } from './reasons.mjs'

export function createDeadLetterQueue({ capacity = 5_000, now = () => 0 } = {}) {
  const cap = Number.isInteger(capacity) && capacity > 0 ? capacity : 5_000
  const clock = typeof now === 'function' ? now : () => 0
  const entries = []
  let dropped = 0
  let seq = 0

  function add({ event, reason, attempts = [], workflow = null, step = null, detail = null } = {}) {
    if (!event || typeof event !== 'object') return null
    seq += 1
    const entry = Object.freeze({
      dlqSeq: seq,
      at: clock(),
      eventId: event.id,
      type: event.type,
      idempotencyKey: event.idempotencyKey ?? null,
      workflow,
      step,
      reason: typeof reason === 'string' ? reason : 'internal_error',
      reasonClass: reasonInfo(reason).class,
      detail,
      attempts: Object.freeze(attempts.map((a) => Object.freeze({ ...a }))),
      requeueable: !NEVER_RETRY.includes(reason) && ['transport', 'budget'].includes(reasonInfo(reason).class) && reason !== 'transport_forbidden',
      event,
    })
    entries.push(entry)
    while (entries.length > cap) {
      entries.shift()
      dropped += 1
    }
    return entry
  }

  function requeue(dlqSeq) {
    const i = entries.findIndex((e) => e.dlqSeq === dlqSeq)
    if (i < 0) return { ok: false, reason: 'malformed_input' }
    const entry = entries[i]
    if (!entry.requeueable) return { ok: false, reason: NEVER_RETRY.includes(entry.reason) ? entry.reason : 'policy_denied', entry }
    entries.splice(i, 1)
    return { ok: true, event: entry.event, entry }
  }

  function byReason() {
    const out = {}
    for (const e of entries) out[e.reason] = (out[e.reason] ?? 0) + 1
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
  }

  return Object.freeze({
    add,
    requeue,
    list: () => entries.slice(),
    size: () => entries.length,
    byReason,
    find: (pred) => entries.filter((e) => typeof pred === 'function' && pred(e)),
    stats: () => ({ size: entries.length, dropped, capacity: cap }),
  })
}
