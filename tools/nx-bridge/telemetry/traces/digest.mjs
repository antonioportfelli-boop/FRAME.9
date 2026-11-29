/** Digest of redacted span attributes. Used as the integrity field on every span. */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { redactAll } from '../redaction.mjs'

export function attributeDigest(attributes) {
  const redacted = redactAll(attributes ?? {})
  return sha256Hex(canonicalize(redacted))
}

export function eventDigest(events) {
  const list = Array.isArray(events) ? events : []
  const redacted = list.map((e) => ({
    name: e?.name ?? '',
    at: e?.at ?? 0,
    attributes: redactAll(e?.attributes ?? {}),
  }))
  return sha256Hex(canonicalize(redacted))
}

export function spanDigest(span) {
  return sha256Hex(
    canonicalize({
      traceId: span?.traceId ?? '',
      spanId: span?.spanId ?? '',
      parentSpanId: span?.parentSpanId ?? null,
      name: span?.name ?? '',
      startedAt: span?.startedAt ?? 0,
      endedAt: span?.endedAt ?? null,
      status: span?.status ?? 'ok',
      attributeDigest: span?.attributeDigest ?? attributeDigest(span?.attributes),
    }),
  )
}
