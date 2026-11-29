/**
 * Search, filter and sort over catalog records.
 *
 * Query string grammar (whitespace separated tokens):
 *   word            free-text term; all terms must match (AND)
 *   "two words"     quoted free-text term
 *   key:value       filter; repeated keys OR together (kind:repo kind:site)
 *   key:a,b         same as key:a key:b
 *   -key:value      negated filter (excludes matches)
 *   sort:field      ascending; sort:-field descending; sort:a,-b multi-key
 *   limit:N         page size (1..500); offset:N  page start (>= 0)
 *
 * Filters (see FILTERS): kind, owner, name, wave, policy, type, sso, tag,
 * tier, capability, state, role, fork, deploy, repo, site, model, has.
 *
 * A filter object form is also accepted:
 *   { text?: string|string[], filters?: { key: value|value[] },
 *     exclude?: { key: value|value[] }, sort?: string|string[],
 *     limit?: number, offset?: number }
 */
import { asArray, compareScalars, getPath, isPlainObject, stableSort } from './util.mjs'
import { allRecords } from './catalog-state.mjs'
import { repoKey } from './validate.mjs'

export const MAX_LIMIT = 500
export const DEFAULT_LIMIT = 50

const bool = (v) => {
  const s = String(v).toLowerCase()
  if (s === 'true' || s === 'yes' || s === '1') return true
  if (s === 'false' || s === 'no' || s === '0') return false
  return null
}

const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : v)

/** Filter name -> predicate(record, value) where value is a lowercase string. */
export const FILTERS = Object.freeze({
  kind: (r, v) => r.kind === v,
  owner: (r, v) => r.kind === 'repo' && r.owner.toLowerCase() === v,
  name: (r, v) => lower(r.name ?? r.modelId ?? r.slug ?? '') === v,
  wave: (r, v) => r.kind === 'repo' && r.wave === v,
  policy: (r, v) => r.kind === 'repo' && lower(r.targetPolicy) === v.replace(/-/g, '_'),
  type: (r, v) => (r.kind === 'binding' ? r.type === v : r.kind === 'repo' ? r.ownerType === v : false),
  sso: (r, v) => r.kind === 'site' && r.ssoRequired === bool(v),
  tag: (r, v) => asArray(r.tags).includes(v),
  tier: (r, v) => r.kind === 'model' && r.tier === v,
  capability: (r, v) => r.kind === 'model' && asArray(r.capabilities).includes(v),
  state: (r, v) => r.kind === 'site' && r.currentDeploy?.state === v,
  role: (r, v) => r.kind === 'site' && r.role === v,
  fork: (r, v) => r.kind === 'repo' && r.fork === bool(v),
  deploy: (r, v) => r.kind === 'binding' && r.deployMode === v.replace(/-/g, '_'),
  repo: (r, v) => {
    const key = repoKey(v) ?? v
    if (r.kind === 'repo') return r.fullName.toLowerCase() === key || r.name.toLowerCase() === key
    if (r.kind === 'binding') return r.repo.toLowerCase() === key || r.repo.toLowerCase().endsWith(`/${key}`)
    return false
  },
  site: (r, v) => {
    if (r.kind === 'site') return r.siteId === v || r.name === v
    if (r.kind === 'binding') return r.siteId === v
    return false
  },
  model: (r, v) => {
    if (r.kind === 'model') return r.modelId === v || asArray(r.aliases).includes(v)
    if (r.kind === 'binding') return r.modelId === v
    return false
  },
  has: (r, v) => {
    switch (v) {
      case 'worktarget':
        return Boolean(r.workTarget)
      case 'sha':
        return Boolean(r.defaultHeadSha || r.workTarget?.sha)
      case 'site':
        return Boolean(r.siteId)
      case 'model':
        return Boolean(r.modelId)
      case 'notes':
        return Boolean(r.notes)
      case 'parent':
        return Boolean(r.parent)
      default:
        return false
    }
  },
})

/** Sortable fields. Dotted paths read nested values. */
export const SORT_FIELDS = Object.freeze([
  'id',
  'kind',
  'name',
  'owner',
  'fullName',
  'wave',
  'targetPolicy',
  'defaultBranch',
  'headTime',
  'siteId',
  'currentDeploy.state',
  'modelId',
  'tier',
  'mockMaxTokens',
  'slug',
  'type',
  'repo',
  'deployMode',
  'relevance',
])

/** Splits a query string into tokens, honouring double quotes. */
export function tokenize(input) {
  const tokens = []
  let i = 0
  const s = String(input ?? '')
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++
    if (i >= s.length) break
    let tok = ''
    let quoted = false
    while (i < s.length && !/\s/.test(s[i])) {
      if (s[i] === '"') {
        quoted = true
        i++
        while (i < s.length && s[i] !== '"') tok += s[i++]
        if (s[i] !== '"') return { ok: false, tokens: [], error: 'unterminated quote' }
        i++
      } else tok += s[i++]
    }
    tokens.push({ text: tok, quoted })
  }
  return { ok: true, tokens, error: null }
}

function emptyQuery() {
  return { terms: [], filters: {}, exclude: {}, sort: [], limit: DEFAULT_LIMIT, offset: 0 }
}

function addFilter(target, key, value) {
  for (const v of String(value).split(',')) {
    const t = v.trim().toLowerCase()
    if (!t) continue
    if (!target[key]) target[key] = []
    if (!target[key].includes(t)) target[key].push(t)
  }
}

function parseSort(value, errors) {
  const out = []
  for (const part of asArray(Array.isArray(value) ? value : String(value).split(','))) {
    const p = String(part).trim()
    if (!p) continue
    const dir = p.startsWith('-') ? 'desc' : 'asc'
    const field = p.replace(/^[-+]/, '')
    if (!SORT_FIELDS.includes(field)) errors.push(`unknown sort field ${field}`)
    else out.push({ field, dir })
  }
  return out
}

function parseInt10(value, min, max, name, errors) {
  const s = String(value)
  if (!/^\d+$/.test(s)) {
    errors.push(`${name} must be a non-negative integer`)
    return null
  }
  const n = Number(s)
  if (n < min || n > max) {
    errors.push(`${name} must be in [${min}, ${max}]`)
    return null
  }
  return n
}

/**
 * Parses a query string or object into a normalized query.
 * Returns `{ ok, query, errors }`; never throws.
 */
export function parseQuery(input) {
  const errors = []
  const q = emptyQuery()
  if (input === undefined || input === null || input === '') return { ok: true, query: q, errors }
  if (typeof input === 'string') {
    if (input.length > 2000) return { ok: false, query: q, errors: ['query too long'] }
    const t = tokenize(input)
    if (!t.ok) return { ok: false, query: q, errors: [t.error] }
    for (const { text, quoted } of t.tokens) {
      const m = quoted ? null : /^(-?)([a-z]+):(.*)$/i.exec(text)
      if (!m) {
        if (text) q.terms.push(text.toLowerCase())
        continue
      }
      const [, neg, rawKey, value] = m
      const key = rawKey.toLowerCase()
      if (key === 'sort') q.sort.push(...parseSort(value, errors))
      else if (key === 'limit') q.limit = parseInt10(value, 1, MAX_LIMIT, 'limit', errors) ?? q.limit
      else if (key === 'offset') q.offset = parseInt10(value, 0, 1_000_000, 'offset', errors) ?? q.offset
      else if (!FILTERS[key]) errors.push(`unknown filter ${key}`)
      else if (!value) errors.push(`filter ${key} needs a value`)
      else addFilter(neg ? q.exclude : q.filters, key, value)
    }
  } else if (isPlainObject(input)) {
    for (const t of asArray(Array.isArray(input.text) ? input.text : input.text ? [input.text] : [])) {
      if (typeof t !== 'string') errors.push('text must be strings')
      else if (t.trim()) q.terms.push(t.trim().toLowerCase())
    }
    for (const [target, source] of [
      [q.filters, input.filters],
      [q.exclude, input.exclude],
    ]) {
      if (source === undefined) continue
      if (!isPlainObject(source)) {
        errors.push('filters/exclude must be objects')
        continue
      }
      for (const [key, value] of Object.entries(source)) {
        if (!FILTERS[key]) errors.push(`unknown filter ${key}`)
        else for (const v of Array.isArray(value) ? value : [value]) addFilter(target, key, v)
      }
    }
    if (input.sort !== undefined) q.sort.push(...parseSort(input.sort, errors))
    if (input.limit !== undefined) q.limit = parseInt10(input.limit, 1, MAX_LIMIT, 'limit', errors) ?? q.limit
    if (input.offset !== undefined) q.offset = parseInt10(input.offset, 0, 1_000_000, 'offset', errors) ?? q.offset
  } else {
    errors.push('query must be a string or object')
  }
  return { ok: errors.length === 0, query: q, errors }
}

/** Text fields searched by free-text terms, per record. */
export function searchableText(record) {
  const parts = [record.id, record.name, record.fullName, record.owner, record.notes, record.modelId, record.slug, record.rule, record.primaryUrl, record.repo, record.family]
  parts.push(...asArray(record.tags), ...asArray(record.aliases), ...asArray(record.capabilities))
  return parts
    .filter((p) => typeof p === 'string' && p)
    .join('\n')
    .toLowerCase()
}

/** Relevance score: exact name 4, name prefix 3, name substring 2, other field 1. */
export function relevance(record, terms) {
  if (!terms.length) return 0
  const name = String(record.name ?? record.modelId ?? record.slug ?? '').toLowerCase()
  let score = 0
  for (const t of terms) {
    if (name === t) score += 4
    else if (name.startsWith(t)) score += 3
    else if (name.includes(t)) score += 2
    else score += 1
  }
  return score
}

function matches(record, q) {
  const text = searchableText(record)
  for (const t of q.terms) if (!text.includes(t)) return false
  for (const [key, values] of Object.entries(q.filters)) {
    if (!values.some((v) => FILTERS[key](record, v))) return false
  }
  for (const [key, values] of Object.entries(q.exclude)) {
    if (values.some((v) => FILTERS[key](record, v))) return false
  }
  return true
}

function sortValue(record, field, terms) {
  if (field === 'relevance') return relevance(record, terms)
  if (field === 'name') return record.name ?? record.modelId ?? record.slug ?? null
  return getPath(record, field) ?? null
}

/**
 * Runs a query over an explicit record list or a catalog state.
 * Returns `{ ok, items, total, query, errors }`; items are the page slice.
 * Default order: relevance desc when there are terms, then id asc.
 */
export function searchRecords(source, input) {
  const parsed = parseQuery(input)
  if (!parsed.ok) return Object.freeze({ ok: false, items: [], total: 0, query: parsed.query, errors: parsed.errors })
  const q = parsed.query
  const records = Array.isArray(source) ? source : allRecords(source)
  const hits = records.filter((r) => r && typeof r === 'object' && matches(r, q))
  const sortKeys = q.sort.length ? q.sort : q.terms.length ? [{ field: 'relevance', dir: 'desc' }] : []
  const sorted = stableSort(hits, (a, b) => {
    for (const { field, dir } of sortKeys) {
      const c = compareScalars(sortValue(a, field, q.terms), sortValue(b, field, q.terms))
      if (c) return dir === 'desc' ? -c : c
    }
    return compareScalars(a.id, b.id, { caseInsensitive: false })
  })
  const items = sorted.slice(q.offset, q.offset + q.limit)
  return Object.freeze({ ok: true, items: Object.freeze(items), total: hits.length, query: q, errors: [] })
}

/** Serializes a normalized query back to its canonical string form. */
export function formatQuery(q) {
  const parts = []
  for (const t of asArray(q?.terms)) parts.push(/\s/.test(t) ? `"${t}"` : t)
  for (const key of Object.keys(q?.filters ?? {}).sort()) parts.push(`${key}:${q.filters[key].join(',')}`)
  for (const key of Object.keys(q?.exclude ?? {}).sort()) parts.push(`-${key}:${q.exclude[key].join(',')}`)
  if (asArray(q?.sort).length) parts.push(`sort:${q.sort.map((s) => (s.dir === 'desc' ? '-' : '') + s.field).join(',')}`)
  if (q?.limit !== undefined && q.limit !== DEFAULT_LIMIT) parts.push(`limit:${q.limit}`)
  if (q?.offset) parts.push(`offset:${q.offset}`)
  return parts.join(' ')
}

/** Groups records by a field (e.g. `kind`, `wave`, `owner`) with counts, sorted by key. */
export function facet(source, field) {
  const records = Array.isArray(source) ? source : allRecords(source)
  const counts = new Map()
  for (const r of records) {
    const v = getPath(r, field)
    const values = Array.isArray(v) ? v : [v]
    for (const value of values) {
      if (value === undefined) continue
      const key = value === null ? 'null' : String(value)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .sort((a, b) => compareScalars(a[0], b[0], { caseInsensitive: false }))
    .map(([value, count]) => Object.freeze({ value, count }))
}
