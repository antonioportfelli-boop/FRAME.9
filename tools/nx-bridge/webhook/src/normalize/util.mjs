/** Field coercion helpers shared by the event normalisers. Pure, never throw. */

export const SHA40_RE = /^[0-9a-f]{40}$/
export const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/
export const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function hasForbiddenRefCharacter(value) {
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return ['~', '^', ':', '?', '*', '[', '\\'].some((character) => value.includes(character))
}

export function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** Return a trimmed string truncated to `max` code points, or null. */
export function str(v, max = 256) {
  if (typeof v !== 'string') return null
  const chars = Array.from(v)
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : v
}

/** First line of a multi-line string, truncated. */
export function firstLine(v, max = 200) {
  if (typeof v !== 'string') return null
  return str(v.split(/\r?\n/, 1)[0], max)
}

export function int(v, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  return Number.isSafeInteger(v) && v >= min && v <= max ? v : null
}

export function bool(v) {
  return typeof v === 'boolean' ? v : null
}

export function sha40(v) {
  return typeof v === 'string' && SHA40_RE.test(v) ? v : null
}

export function login(v) {
  return typeof v === 'string' && LOGIN_RE.test(v) ? v : null
}

export function repoName(v) {
  return typeof v === 'string' && REPO_RE.test(v) ? v : null
}

export function oneOf(v, list) {
  return typeof v === 'string' && list.includes(v) ? v : null
}

/** Strict ISO-8601 instant (zone required) or null. */
export function iso(v) {
  if (typeof v !== 'string') return null
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(v)) return null
  return Number.isFinite(Date.parse(v)) ? v : null
}

/** Accept an http(s) URL whose host matches one of `hosts` (exact or subdomain). */
export function urlOn(v, hosts) {
  if (typeof v !== 'string' || v.length > 2048) return null
  let u
  try {
    u = new URL(v)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username || u.password) return null
  const host = u.hostname.toLowerCase()
  if (!hosts.some((h) => host === h || host.endsWith(`.${h}`))) return null
  return u.toString()
}

/** Validate a git ref (subset of git-check-ref-format rules). */
export function gitRef(v) {
  if (typeof v !== 'string' || v.length === 0 || v.length > 255) return null
  if (!v.startsWith('refs/')) return null
  if (hasForbiddenRefCharacter(v)) return null
  if (v.includes('..') || v.includes('@{') || v.endsWith('/') || v.endsWith('.lock') || v.endsWith('.')) return null
  if (v.split('/').some((seg) => seg === '' || seg.startsWith('.'))) return null
  return v
}

export function branchName(v) {
  if (typeof v !== 'string' || v.length === 0) return null
  return gitRef(`refs/heads/${v}`) ? v : null
}

export function stringList(v, { max = 20, itemMax = 100, pick = (x) => x } = {}) {
  if (!Array.isArray(v)) return []
  const out = []
  for (const item of v) {
    const s = str(pick(item), itemMax)
    if (s !== null) out.push(s)
    if (out.length >= max) break
  }
  return out
}

export function fail(code, detail) {
  return { ok: false, code, detail }
}
