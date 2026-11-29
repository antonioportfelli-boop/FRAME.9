/**
 * Conversation store over an injected sink (in-memory by default).
 *
 * Messages are validated and secret-scanned before they are stored; a
 * message with secret-shaped content is rejected and never persisted. Ids are
 * deterministic (`conv_` + derived hex) so test runs are reproducible.
 *
 * Sink contract: { get(id), set(id, value), delete(id), keys() } — all sync.
 */
import { deriveSeed } from './prng.mjs'
import { REASONS } from './reason-codes.mjs'
import { checkSecrets, DEFAULT_LIMITS, validateMessages } from './hygiene.mjs'
import { fitMessages } from './budget.mjs'

export const DEFAULT_STORE_LIMITS = Object.freeze({ maxConversations: 1000, maxMessagesPerConversation: 512 })

export function createMemorySink() {
  const map = new Map()
  return {
    get: (id) => map.get(id),
    set: (id, value) => {
      map.set(id, value)
    },
    delete: (id) => map.delete(id),
    keys: () => [...map.keys()],
  }
}

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v))
}

function result(ok, reason, value = null, detail = null) {
  return { ok, reason, value, detail }
}

export function createConversationStore({ sink, seed = '', limits = {}, messageLimits = DEFAULT_LIMITS, clock } = {}) {
  const store = sink && typeof sink.get === 'function' && typeof sink.set === 'function' ? sink : createMemorySink()
  const cfg = { ...DEFAULT_STORE_LIMITS, ...limits }
  const now = typeof clock === 'function' ? clock : () => 0
  let counter = 0

  function nextId() {
    counter += 1
    let id = `conv_${deriveSeed(seed, `conversation:${counter}`).slice(0, 20)}`
    while (store.get(id) !== undefined) {
      counter += 1
      id = `conv_${deriveSeed(seed, `conversation:${counter}`).slice(0, 20)}`
    }
    return id
  }

  function create({ system, meta, id } = {}) {
    if (store.keys().length >= cfg.maxConversations) return result(false, REASONS.CONVERSATION_LIMIT)
    if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || store.get(id) !== undefined)) {
      return result(false, REASONS.INVALID_PARAMETER, null, { field: 'id' })
    }
    const messages = []
    if (system !== undefined) {
      const msg = { role: 'system', content: system }
      const v = validateMessages([msg], messageLimits)
      if (!v.ok) return result(false, v.reason, null, v.detail)
      const s = checkSecrets([msg], '$.system')
      if (!s.ok) return result(false, s.reason, null, s.detail)
      messages.push(msg)
    }
    if (meta !== undefined && (typeof meta !== 'object' || meta === null || Array.isArray(meta))) {
      return result(false, REASONS.INVALID_PARAMETER, null, { field: 'meta' })
    }
    const metaCheck = checkSecrets(meta ?? {}, '$.meta')
    if (!metaCheck.ok) return result(false, metaCheck.reason, null, metaCheck.detail)
    const convId = id ?? nextId()
    const record = { id: convId, createdAt: now(), updatedAt: now(), meta: clone(meta ?? {}), messages, revision: 0 }
    store.set(convId, record)
    return result(true, REASONS.OK, clone(record))
  }

  function get(id) {
    const rec = store.get(id)
    if (rec === undefined) return result(false, REASONS.CONVERSATION_NOT_FOUND)
    return result(true, REASONS.OK, clone(rec))
  }

  function append(id, message) {
    const rec = store.get(id)
    if (rec === undefined) return result(false, REASONS.CONVERSATION_NOT_FOUND)
    const list = Array.isArray(message) ? message : [message]
    if (list.length === 0) return result(false, REASONS.EMPTY_MESSAGES)
    if (rec.messages.length + list.length > cfg.maxMessagesPerConversation) return result(false, REASONS.CONVERSATION_LIMIT)
    const v = validateMessages([...rec.messages, ...list], messageLimits)
    if (!v.ok) return result(false, v.reason, null, v.detail)
    const s = checkSecrets(list, '$.append')
    if (!s.ok) return result(false, s.reason, null, s.detail)
    const next = { ...rec, messages: [...rec.messages, ...clone(list)], updatedAt: now(), revision: rec.revision + 1 }
    store.set(id, next)
    return result(true, REASONS.OK, clone(next))
  }

  function list() {
    const ids = store.keys().slice().sort()
    return result(
      true,
      REASONS.OK,
      ids.map((id) => {
        const r = store.get(id)
        return { id, messages: r.messages.length, revision: r.revision, updatedAt: r.updatedAt }
      }),
    )
  }

  /** Copy a conversation, optionally only the first `upTo` messages. */
  function fork(id, { upTo } = {}) {
    const rec = store.get(id)
    if (rec === undefined) return result(false, REASONS.CONVERSATION_NOT_FOUND)
    if (store.keys().length >= cfg.maxConversations) return result(false, REASONS.CONVERSATION_LIMIT)
    const n = Number.isInteger(upTo) && upTo >= 0 ? Math.min(upTo, rec.messages.length) : rec.messages.length
    const newId = nextId()
    const copy = { id: newId, createdAt: now(), updatedAt: now(), meta: { ...clone(rec.meta), forkedFrom: id }, messages: clone(rec.messages.slice(0, n)), revision: 0 }
    store.set(newId, copy)
    return result(true, REASONS.OK, clone(copy))
  }

  function remove(id) {
    if (store.get(id) === undefined) return result(false, REASONS.CONVERSATION_NOT_FOUND)
    store.delete(id)
    return result(true, REASONS.OK, { id })
  }

  /** Messages that fit `maxPromptTokens`, oldest dropped first, system kept. */
  function window(id, maxPromptTokens, { tools } = {}) {
    const rec = store.get(id)
    if (rec === undefined) return result(false, REASONS.CONVERSATION_NOT_FOUND)
    const fit = fitMessages(rec.messages, maxPromptTokens, { tools })
    return result(true, REASONS.OK, { messages: clone(fit.messages), dropped: fit.dropped, tokens: fit.tokens })
  }

  return Object.freeze({ create, get, append, list, fork, remove, window, size: () => store.keys().length })
}
