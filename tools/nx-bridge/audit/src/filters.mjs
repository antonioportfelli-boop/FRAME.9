/**
 * Filters and cursor pagination over an ordered (by seq) entry list.
 *
 * Filter options:
 *   since   ISO-8601 string or epoch ms, inclusive lower bound on `ts`
 *   until   ISO-8601 string or epoch ms, exclusive upper bound on `ts`
 *   actor   string or array of strings (exact match, any-of)
 *   query   query-language string (see query.mjs)
 *   limit   page size, 1..500 (default 50)
 *   order   'asc' (default) or 'desc' by seq
 *   cursor  opaque string returned as `nextCursor` by the previous page
 *
 * A cursor is bound to the filter that produced it (by a digest of the normalized
 * filter, excluding limit). Reusing it with a different filter is refused with
 * `cursor_mismatch` instead of silently returning a confusing page.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { FILTER_REASONS as F } from './reason-codes.mjs'
import { compileQuery, evaluate } from './query.mjs'
import { ACTOR_RE } from './taxonomy.mjs'

export const PAGE_DEFAULTS = Object.freeze({ limit: 50, maxLimit: 500, order: 'asc' })
export const CURSOR_VERSION = 1

function parseTime(v) {
  if (v === undefined || v === null) return { ok: true, ms: null }
  if (typeof v === 'number') return Number.isFinite(v) ? { ok: true, ms: v } : { ok: false, ms: null }
  if (typeof v === 'string' && v.trim()) {
    const ms = Date.parse(v)
    return Number.isFinite(ms) ? { ok: true, ms } : { ok: false, ms: null }
  }
  if (v instanceof Date && Number.isFinite(v.getTime())) return { ok: true, ms: v.getTime() }
  return { ok: false, ms: null }
}

/**
 * Normalize filter options. Returns a frozen `{ ok, filter, reasons }`. The
 * normalized filter carries the compiled query AST and a `digest` used for cursors.
 */
export function normalizeFilter(options = {}) {
  const o = options && typeof options === 'object' ? options : {}
  const reasons = []
  const since = parseTime(o.since)
  const until = parseTime(o.until)
  if (!since.ok || !until.ok) reasons.push(F.timeInvalid)
  if (since.ok && until.ok && since.ms !== null && until.ms !== null && since.ms > until.ms) reasons.push(F.rangeInverted)
  let actors = null
  if (o.actor !== undefined && o.actor !== null) {
    const list = Array.isArray(o.actor) ? o.actor : [o.actor]
    if (list.length === 0 || list.length > 64 || !list.every((a) => typeof a === 'string' && ACTOR_RE.test(a))) {
      reasons.push(F.actorInvalid)
    } else {
      actors = [...new Set(list)].sort()
    }
  }
  let limit = PAGE_DEFAULTS.limit
  if (o.limit !== undefined) {
    if (!Number.isSafeInteger(o.limit) || o.limit < 1 || o.limit > PAGE_DEFAULTS.maxLimit) reasons.push(F.limitInvalid)
    else limit = o.limit
  }
  const order = o.order === undefined ? PAGE_DEFAULTS.order : o.order
  if (order !== 'asc' && order !== 'desc') reasons.push(F.orderInvalid)
  let compiled = null
  if (o.query !== undefined && o.query !== null && o.query !== '') {
    compiled = compileQuery(o.query)
    if (!compiled.ok) reasons.push(...compiled.reasons)
  }
  if (reasons.length) return Object.freeze({ ok: false, filter: null, reasons: Object.freeze([...new Set(reasons)]) })
  const identity = {
    since: since.ms,
    until: until.ms,
    actors,
    query: compiled ? compiled.canonical : null,
    order,
  }
  return Object.freeze({
    ok: true,
    reasons: Object.freeze([]),
    filter: Object.freeze({
      ...identity,
      actors: actors ? Object.freeze(actors) : null,
      limit,
      ast: compiled ? compiled.ast : null,
      digest: sha256Hex(canonicalize(identity)),
    }),
  })
}

/** True when `entry` passes the time, actor and query parts of `filter`. */
export function matchesFilter(entry, filter) {
  if (!entry || !Number.isSafeInteger(entry.seq)) return false
  const ms = Date.parse(entry.ts)
  if (filter.since !== null && !(ms >= filter.since)) return false
  if (filter.until !== null && !(ms < filter.until)) return false
  if (filter.actors && !filter.actors.includes(entry.actor)) return false
  return evaluate(filter.ast, entry)
}

function toBase64Url(s) {
  return Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64').toString('utf8')
}

/** Encode an opaque cursor positioned after `seq`. */
export function encodeCursor(seq, filter) {
  return toBase64Url(JSON.stringify({ v: CURSOR_VERSION, s: seq, o: filter.order, f: filter.digest.slice(0, 16) }))
}

/** Decode and validate a cursor against `filter`. Returns `{ ok, seq, reason }`. */
export function decodeCursor(cursor, filter) {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    return Object.freeze({ ok: false, seq: null, reason: F.cursorInvalid })
  }
  let parsed
  try {
    parsed = JSON.parse(fromBase64Url(cursor))
  } catch {
    return Object.freeze({ ok: false, seq: null, reason: F.cursorInvalid })
  }
  if (!parsed || parsed.v !== CURSOR_VERSION || !Number.isSafeInteger(parsed.s) || parsed.s < 0 || typeof parsed.f !== 'string') {
    return Object.freeze({ ok: false, seq: null, reason: F.cursorInvalid })
  }
  if (parsed.o !== filter.order || parsed.f !== filter.digest.slice(0, 16)) {
    return Object.freeze({ ok: false, seq: null, reason: F.cursorMismatch })
  }
  return Object.freeze({ ok: true, seq: parsed.s, reason: 'ok' })
}

/**
 * Page through `entries` (ascending by seq) with a normalized filter. Returns a
 * frozen `{ ok, items, nextCursor, scanned, reasons }`. `nextCursor` is null on the
 * last page. Entries without a numeric seq (corrupt placeholders) are skipped.
 */
export function paginate(entries, filter, cursor = null) {
  const list = Array.isArray(entries) ? entries : []
  let after = null
  if (cursor !== null && cursor !== undefined) {
    const c = decodeCursor(cursor, filter)
    if (!c.ok) return Object.freeze({ ok: false, items: Object.freeze([]), nextCursor: null, scanned: 0, reasons: Object.freeze([c.reason]) })
    after = c.seq
  }
  const items = []
  let scanned = 0
  let more = false
  const asc = filter.order === 'asc'
  const start = asc ? 0 : list.length - 1
  const step = asc ? 1 : -1
  for (let i = start; i >= 0 && i < list.length; i += step) {
    const e = list[i]
    if (!e || !Number.isSafeInteger(e.seq)) continue
    if (after !== null && (asc ? e.seq <= after : e.seq >= after)) continue
    scanned++
    if (!matchesFilter(e, filter)) continue
    if (items.length === filter.limit) {
      more = true
      break
    }
    items.push(e)
  }
  const nextCursor = more && items.length ? encodeCursor(items[items.length - 1].seq, filter) : null
  return Object.freeze({ ok: true, items: Object.freeze(items), nextCursor, scanned, reasons: Object.freeze([]) })
}
