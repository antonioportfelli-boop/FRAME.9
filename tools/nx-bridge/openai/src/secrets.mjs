/**
 * Secret-shape detection for prompts, tool definitions and tool arguments.
 *
 * Extends the frozen kernel pattern (sk-, ghp_, gho_, github_pat_, nfp_, nf_,
 * Bearer) with further well-known credential shapes. Matches are reported by
 * kind and location only; the matched text is never returned or logged.
 */
import { SECRET_VALUE_RE } from '../_common/integration-api.mjs'

export const SECRET_PATTERNS = Object.freeze([
  Object.freeze({ kind: 'openai_key', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}/g }),
  Object.freeze({ kind: 'github_token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g }),
  Object.freeze({ kind: 'github_pat', re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g }),
  Object.freeze({ kind: 'netlify_token', re: /\bnfp_[A-Za-z0-9]{20,}/g }),
  Object.freeze({ kind: 'bearer', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g }),
  Object.freeze({ kind: 'aws_access_key', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g }),
  Object.freeze({ kind: 'slack_token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g }),
  Object.freeze({ kind: 'private_key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY(?: BLOCK)?-----/g }),
  Object.freeze({ kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g }),
  Object.freeze({ kind: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g }),
  Object.freeze({ kind: 'stripe_key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g }),
  Object.freeze({ kind: 'url_credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s/@]{3,}@/gi }),
  Object.freeze({ kind: 'assignment', re: /\b(?:api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{12,}/gi }),
])

/** Kernel pattern kept as a final catch-all so this module is never weaker than the contract. */
function kernelMatches(text) {
  const re = new RegExp(SECRET_VALUE_RE.source, 'g')
  return re.test(text)
}

/** Scan a single string. Returns array of { kind, index, length } (no matched text). */
export function scanText(text) {
  if (typeof text !== 'string' || text.length === 0) return []
  const hits = []
  for (const { kind, re } of SECRET_PATTERNS) {
    const r = new RegExp(re.source, re.flags)
    let m
    while ((m = r.exec(text)) !== null) {
      hits.push({ kind, index: m.index, length: m[0].length })
      if (m[0].length === 0) r.lastIndex += 1
    }
  }
  if (hits.length === 0 && kernelMatches(text)) hits.push({ kind: 'kernel_pattern', index: -1, length: 0 })
  hits.sort((a, b) => a.index - b.index || a.kind.localeCompare(b.kind))
  return hits
}

/**
 * Walk any JSON-like value and report secret-shaped strings with a JSON path.
 * Keys are scanned too because secrets are sometimes pasted as object keys.
 */
export function scanValue(value, path = '$', out = [], depth = 0) {
  if (depth > 32) return out
  if (typeof value === 'string') {
    for (const hit of scanText(value)) out.push({ path, kind: hit.kind })
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => scanValue(v, `${path}[${i}]`, out, depth + 1))
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      for (const hit of scanText(k)) out.push({ path: `${path}{key}`, kind: hit.kind })
      scanValue(v, `${path}.${k}`, out, depth + 1)
    }
  }
  return out
}

export function hasSecret(value) {
  return scanValue(value).length > 0
}

/** Replace every detected secret in a string with a typed placeholder. */
export function redactText(text) {
  if (typeof text !== 'string') return text
  let out = text
  for (const { kind, re } of SECRET_PATTERNS) {
    out = out.replace(new RegExp(re.source, re.flags), `[REDACTED:${kind}]`)
  }
  return out.replace(new RegExp(SECRET_VALUE_RE.source, 'g'), '[REDACTED]')
}

const SECRET_KEY_RE = /token|secret|authorization|password|api[_-]?key|cookie|set-cookie/i

/** Deep redaction: secret-named keys become [REDACTED], strings are pattern-redacted. */
export function redactDeep(value, depth = 0) {
  if (depth > 32) return '[TRUNCATED]'
  if (typeof value === 'string') return redactText(value)
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1))
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) && (typeof v === 'string' || typeof v === 'number') ? '[REDACTED]' : redactDeep(v, depth + 1)
    }
    return out
  }
  return value
}
