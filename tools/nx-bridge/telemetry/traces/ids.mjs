/** Trace and span identifiers. Deterministic when a seed is supplied. */
import { deriveHex, normalizeSeed, spanId as makeSpanId, traceId as makeTraceId } from '../ids.mjs'

const TRACE_RE = /^[0-9a-f]{32}$/
const SPAN_RE = /^[0-9a-f]{16}$/

export function isTraceId(value) {
  return typeof value === 'string' && TRACE_RE.test(value)
}

export function isSpanId(value) {
  return typeof value === 'string' && SPAN_RE.test(value)
}

export function newTraceId(seed, seq) {
  return makeTraceId(normalizeSeed(seed), seq)
}

export function newSpanId(seed, seq) {
  return makeSpanId(normalizeSeed(seed), seq)
}

export function childTraceContext({ traceId, spanId, seed, seq }) {
  const tid = isTraceId(traceId) ? traceId : newTraceId(seed, seq)
  const sid = newSpanId(seed, seq)
  const parent = isSpanId(spanId) ? spanId : null
  return Object.freeze({ traceId: tid, spanId: sid, parentSpanId: parent })
}

export function parseTraceparent(header) {
  if (typeof header !== 'string') return null
  const parts = header.trim().split('-')
  if (parts.length < 4) return null
  const version = parts[0]
  const traceId = parts[1]
  const spanId = parts[2]
  const flags = parts[3]
  if (version !== '00' || !isTraceId(traceId) || !isSpanId(spanId)) return null
  return Object.freeze({ version, traceId, spanId, flags, parentSpanId: spanId })
}

export function formatTraceparent({ traceId, spanId, flags = '01' }) {
  if (!isTraceId(traceId) || !isSpanId(spanId)) return null
  const fl = typeof flags === 'string' && /^[0-9a-f]{2}$/.test(flags) ? flags : '01'
  return `00-${traceId}-${spanId}-${fl}`
}

export { deriveHex }
