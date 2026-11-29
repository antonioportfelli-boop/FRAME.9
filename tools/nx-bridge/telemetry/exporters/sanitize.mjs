/** Last-chance sanitizer. If a secret shape would be exported, scrub and count it. */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { containsSecret, redactAll, scanSecrets, scrubOrReplace } from '../redaction.mjs'

export function sanitizeRecord(record) {
  const redacted = redactAll(record)
  const scrubbed = scrubOrReplace(redacted)
  const scan = scanSecrets(scrubbed)
  return Object.freeze({
    record: scrubbed,
    hits: scan.hits.length,
    ok: scan.ok,
    digest: sha256Hex(canonicalize(scrubbed)),
  })
}

export function sanitizeText(text) {
  if (typeof text !== 'string') return { text: '', hits: 0, ok: true }
  const scrubbed = scrubOrReplace(text)
  const out = typeof scrubbed === 'string' ? scrubbed : '[REDACTED]'
  const scan = scanSecrets(out)
  return Object.freeze({ text: out, hits: scan.hits.length, ok: scan.ok })
}

export function assertNoSecrets(value) {
  if (containsSecret(value)) return Object.freeze({ ok: false, reason: 'sanitizer_hit' })
  const scan = scanSecrets(value)
  return Object.freeze({ ok: scan.ok, reason: scan.ok ? 'ok' : 'sanitizer_hit', hits: scan.hits })
}

export function walkStrings(value, visit) {
  if (typeof value === 'string') {
    visit(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) walkStrings(item, visit)
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value)) walkStrings(v, visit)
  }
}
