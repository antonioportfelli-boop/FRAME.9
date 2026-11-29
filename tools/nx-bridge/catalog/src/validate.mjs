/**
 * Format validators for catalog fields. These check *shape only*: a SHA that
 * passes `isCommitSha` is well-formed, not proven to exist upstream.
 * Every validator is total: any input returns a boolean, never throws.
 */

export const COMMIT_SHA_RE = /^[0-9a-f]{40}$/
export const ABBREV_SHA_RE = /^[0-9a-f]{7,39}$/
export const GITHUB_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/
export const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/
export const NETLIFY_SITE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const NETLIFY_OBJECT_ID_RE = /^[0-9a-f]{24}$/
export const NETLIFY_SITE_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
export const MODEL_ID_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/
export const ISO_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/

export const NETLIFY_DEPLOY_STATES = Object.freeze([
  'new',
  'pending',
  'uploading',
  'uploaded',
  'preparing',
  'prepared',
  'processing',
  'building',
  'ready',
  'error',
  'retrying',
])

export const NETLIFY_DEPLOY_CONTEXTS = Object.freeze(['production', 'deploy-preview', 'branch'])

export function isCommitSha(value) {
  return typeof value === 'string' && COMMIT_SHA_RE.test(value)
}

export function isAbbrevSha(value) {
  return typeof value === 'string' && ABBREV_SHA_RE.test(value)
}

/** True when `short` is a prefix abbreviation of the full SHA `full`. */
export function shaMatchesPrefix(full, short) {
  return isCommitSha(full) && (isAbbrevSha(short) || isCommitSha(short)) && full.startsWith(short)
}

export function isGithubLogin(value) {
  return typeof value === 'string' && GITHUB_LOGIN_RE.test(value)
}

export function isRepoName(value) {
  return typeof value === 'string' && REPO_NAME_RE.test(value) && value !== '.' && value !== '..' && !value.endsWith('.git')
}

/**
 * Validates a branch name using the subset of `git check-ref-format --branch`
 * rules that matter for remote branch names.
 */
export function isBranchName(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255) return false
  if (value === '@' || value.startsWith('-') || value.startsWith('/')) return false
  if (value.endsWith('/') || value.endsWith('.')) return false
  if (value.includes('..') || value.includes('//') || value.includes('@{')) return false
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(value)) return false
  for (const part of value.split('/')) {
    if (part.startsWith('.') || part.endsWith('.lock')) return false
  }
  return true
}

export function isNetlifySiteId(value) {
  return typeof value === 'string' && NETLIFY_SITE_ID_RE.test(value)
}

export function isNetlifyObjectId(value) {
  return typeof value === 'string' && NETLIFY_OBJECT_ID_RE.test(value)
}

export function isNetlifySiteName(value) {
  return typeof value === 'string' && NETLIFY_SITE_NAME_RE.test(value)
}

export function isDeployState(value) {
  return NETLIFY_DEPLOY_STATES.includes(value)
}

export function isDeployContext(value) {
  return NETLIFY_DEPLOY_CONTEXTS.includes(value)
}

export function isModelId(value) {
  return typeof value === 'string' && MODEL_ID_RE.test(value)
}

export function isIsoTimestamp(value) {
  return typeof value === 'string' && ISO_TS_RE.test(value) && Number.isFinite(Date.parse(value))
}

/** http(s) URL without embedded credentials, query-string secrets or fragments. */
export function isPublicHttpUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return false
  let url
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  if (url.search || url.hash) return false
  return url.hostname.length > 0
}

/** True for `<name>.netlify.app` style primary URLs. */
export function isNetlifyAppUrl(value) {
  if (!isPublicHttpUrl(value)) return false
  const { hostname } = new URL(value)
  return /^[a-z0-9-]+\.netlify\.app$/.test(hostname)
}

/**
 * Parses a repository reference into `{ owner, name, fullName }`.
 * Accepts `owner/name`, `owner/name.git`, `https://github.com/owner/name(.git)`,
 * `git@github.com:owner/name.git`. Returns null for anything else.
 */
export function parseRepoRef(value) {
  if (typeof value !== 'string') return null
  let s = value.trim()
  if (!s) return null
  const ssh = /^git@github\.com:(.+)$/i.exec(s)
  if (ssh) {
    s = ssh[1]
  } else if (/^https?:\/\//i.test(s)) {
    let url
    try {
      url = new URL(s)
    } catch {
      return null
    }
    if (url.hostname.toLowerCase() !== 'github.com' && url.hostname.toLowerCase() !== 'www.github.com') return null
    if (url.username || url.password) return null
    s = url.pathname.replace(/^\/+/, '').replace(/\/+$/, '')
  }
  if (s.toLowerCase().endsWith('.git')) s = s.slice(0, -4)
  const parts = s.split('/')
  if (parts.length !== 2) return null
  const [owner, name] = parts
  if (!isGithubLogin(owner) || !isRepoName(name)) return null
  return Object.freeze({ owner, name, fullName: `${owner}/${name}` })
}

/** Case-insensitive repo key; GitHub treats owner and name case-insensitively. */
export function repoKey(value) {
  const ref = parseRepoRef(value)
  return ref ? ref.fullName.toLowerCase() : null
}

/** Accumulates `{ field, code, message }` errors for record validation. */
export function createErrorList(prefix = '') {
  const errors = []
  const fieldName = (field) => (prefix ? `${prefix}.${field}` : field)
  return {
    errors,
    add(field, code, message) {
      errors.push(Object.freeze({ field: fieldName(field), code, message }))
    },
    require(cond, field, code, message) {
      if (!cond) this.add(field, code, message)
      return Boolean(cond)
    },
    get ok() {
      return errors.length === 0
    },
  }
}
