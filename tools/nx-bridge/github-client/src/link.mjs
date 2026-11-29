/**
 * RFC 8288 `Link` header parsing and GitHub pagination helpers.
 */

import { GITHUB_API_ORIGIN } from './constants.mjs'

const LINK_PART_RE = /^\s*<([^>]*)>\s*((?:;\s*[^;]*)*)$/

/**
 * Splits a Link header on commas that are not inside `<...>` or quotes.
 * @param {string} header
 */
function splitLinkHeader(header) {
  const parts = []
  let depth = 0
  let quoted = false
  let start = 0
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i]
    if (ch === '"' && depth === 0) quoted = !quoted
    else if (!quoted && ch === '<') depth += 1
    else if (!quoted && ch === '>') depth = Math.max(0, depth - 1)
    else if (!quoted && depth === 0 && ch === ',') {
      parts.push(header.slice(start, i))
      start = i + 1
    }
  }
  parts.push(header.slice(start))
  return parts.filter((p) => p.trim() !== '')
}

function parseParams(raw) {
  const params = {}
  for (const piece of raw.split(';')) {
    const trimmed = piece.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) {
      params[trimmed.toLowerCase()] = ''
      continue
    }
    const key = trimmed.slice(0, eq).trim().toLowerCase()
    let value = trimmed.slice(eq + 1).trim()
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1)
    params[key] = value
  }
  return params
}

/**
 * Parses a Link header into `{ next, prev, first, last }` where each entry is
 * `{ url, path, query, page, perPage }` or absent. Unknown rels are kept
 * under `other`. Never throws; malformed input yields an empty result.
 */
export function parseLinkHeader(header) {
  const result = { links: {}, other: {} }
  if (typeof header !== 'string' || header.length === 0 || header.length > 16_384) return result
  for (const part of splitLinkHeader(header)) {
    const match = LINK_PART_RE.exec(part)
    if (!match) continue
    const target = parseLinkTarget(match[1])
    if (!target) continue
    const params = parseParams(match[2] || '')
    const rels = (params.rel || '').split(/\s+/).filter(Boolean)
    for (const rel of rels) {
      const key = rel.toLowerCase()
      if (key === 'next' || key === 'prev' || key === 'first' || key === 'last') result.links[key] = target
      else result.other[key] = target
    }
  }
  return result
}

/**
 * Parses an absolute Link target. Only `https://api.github.com` targets are
 * accepted; anything else is ignored so pagination can never be steered to
 * another host.
 */
export function parseLinkTarget(url, { origin = GITHUB_API_ORIGIN } = {}) {
  if (typeof url !== 'string' || !url) return null
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.origin !== origin) return null
  if (parsed.username || parsed.password) return null
  const query = {}
  for (const [key, value] of parsed.searchParams.entries()) query[key] = value
  const page = toPositiveInt(query.page)
  const perPage = toPositiveInt(query.per_page)
  return Object.freeze({ url: parsed.toString(), path: parsed.pathname, query: Object.freeze(query), page, perPage })
}

function toPositiveInt(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * Summarises pagination for an envelope: current page, page size, and the
 * page numbers of each rel that is present.
 */
export function paginationSummary(linkHeader, { page, perPage } = {}) {
  const { links } = parseLinkHeader(linkHeader)
  const summary = {
    page: Number.isSafeInteger(page) ? page : 1,
    perPage: Number.isSafeInteger(perPage) ? perPage : null,
    next: links.next?.page ?? null,
    prev: links.prev?.page ?? null,
    first: links.first?.page ?? null,
    last: links.last?.page ?? null,
    hasNext: Boolean(links.next),
  }
  return Object.freeze(summary)
}

/**
 * Builds a Link header for a path and page window. Used by the fake server and
 * by tests; the inverse of `parseLinkHeader`.
 */
export function formatLinkHeader(path, { page, perPage, lastPage, query = {} }, { origin = GITHUB_API_ORIGIN } = {}) {
  if (!Number.isSafeInteger(lastPage) || lastPage <= 1) return ''
  const make = (p) => {
    const params = new URLSearchParams()
    for (const key of Object.keys(query).sort()) {
      if (key === 'page' || key === 'per_page') continue
      params.set(key, String(query[key]))
    }
    params.set('per_page', String(perPage))
    params.set('page', String(p))
    return `<${origin}${path}?${params.toString()}>`
  }
  const parts = []
  if (page < lastPage) parts.push(`${make(page + 1)}; rel="next"`, `${make(lastPage)}; rel="last"`)
  if (page > 1) parts.push(`${make(1)}; rel="first"`, `${make(page - 1)}; rel="prev"`)
  return parts.join(', ')
}
