/** Token-like field detection and redaction. Never throws. */

export const REDACTED = '[REDACTED]'

const SECRET_KEY_NAMES = Object.freeze([
  'token',
  'secret',
  'apikey',
  'password',
  'bearer',
  'accesstoken',
  'authtoken',
  'authorization',
  'clientsecret',
  'privatekey',
  'refreshtoken',
  'sessiontoken',
  'idtoken',
])

const VALUE_PREFIXES = Object.freeze(['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'sk-', 'xox', 'xoxb-', 'xoxp-', 'xoxa-', 'xoxr-'])

/**
 * Normalize a key for secret-name comparison: lowercase, strip _ - and spaces.
 * @param {string} key
 * @returns {string}
 */
export function normalizeKey(key) {
  try {
    return String(key).toLowerCase().replace(/[_-\s]/g, '')
  } catch {
    return ''
  }
}

/**
 * @param {string} key
 * @returns {boolean}
 */
export function isSecretKey(key) {
  try {
    const norm = normalizeKey(key)
    if (!norm) return false
    if (SECRET_KEY_NAMES.includes(norm)) return true
    // compound names such as openAiApiKey, slackBotToken, dbPassword
    return SECRET_KEY_NAMES.some((n) => norm.endsWith(n) && norm.length > n.length)
  } catch {
    return false
  }
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSecretValue(value) {
  try {
    if (typeof value !== 'string' || value.length === 0) return false
    const trimmed = value.trim()
    const lower = trimmed.toLowerCase()
    if (lower.startsWith('bearer ')) return true
    for (const prefix of VALUE_PREFIXES) {
      if (trimmed.startsWith(prefix) || lower.startsWith(prefix.toLowerCase())) return true
    }
    return false
  } catch {
    return false
  }
}

/**
 * Recursively find token-like keys or values on an already-inspected plain tree.
 * @param {unknown} value
 * @returns {{ found: boolean, paths: string[] }}
 */
export function findSecrets(value) {
  const paths = []
  try {
    visit(value, '', paths)
  } catch {
    return { found: true, paths: paths.length ? paths : ['<unreadable>'] }
  }
  return { found: paths.length > 0, paths }
}

function visit(value, path, paths) {
  if (value === null || value === undefined) return
  if (typeof value === 'string') {
    if (isSecretValue(value)) paths.push(path || '$')
    return
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) visit(value[i], path ? `${path}[${i}]` : `[${i}]`, paths)
    return
  }
  if (typeof value !== 'object') return
  for (const key of Object.keys(value)) {
    const next = path ? `${path}.${key}` : key
    if (isSecretKey(key)) paths.push(next)
    visit(value[key], next, paths)
  }
}

/**
 * Return a deep copy with secret keys/values replaced by REDACTED.
 * Input must already be a plain inspected tree.
 * @param {unknown} value
 * @returns {unknown}
 */
export function redact(value) {
  try {
    return cloneRedact(value)
  } catch {
    return { redacted: true, reason: 'redact_failed', operational: false }
  }
}

function cloneRedact(value) {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return isSecretValue(value) ? REDACTED : value
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => cloneRedact(item))
  const out = {}
  for (const key of Object.keys(value)) {
    if (isSecretKey(key)) {
      out[key] = REDACTED
    } else {
      out[key] = cloneRedact(value[key])
    }
  }
  return out
}

/**
 * True if a raw (possibly hostile) candidate appears to carry token-like fields.
 * Fail closed: unreadable input is treated as secret-bearing.
 * @param {unknown} value
 * @returns {boolean}
 */
export function containsSecrets(value) {
  const found = findSecrets(value)
  return found.found
}
