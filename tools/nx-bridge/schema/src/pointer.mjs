/** RFC 6901 JSON Pointer helpers. Pure, never throw. */

export function escapeToken(token) {
  return String(token).replace(/~/g, '~0').replace(/\//g, '~1')
}

export function unescapeToken(token) {
  return String(token).replace(/~1/g, '/').replace(/~0/g, '~')
}

export function appendPointer(base, token) {
  return `${base}/${escapeToken(token)}`
}

export function joinPointer(tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) return ''
  return tokens.map((t) => `/${escapeToken(t)}`).join('')
}

/** Split a pointer into raw tokens. Returns null when the pointer is malformed. */
export function parsePointer(pointer) {
  if (typeof pointer !== 'string') return null
  if (pointer === '') return []
  if (pointer[0] !== '/') return null
  const raw = pointer.slice(1).split('/')
  for (const t of raw) {
    // `~` must be followed by 0 or 1.
    if (/~(?![01])/.test(t)) return null
  }
  return raw.map(unescapeToken)
}

/**
 * Resolve a pointer against a document. Only own properties are followed, so a
 * pointer such as `/__proto__/polluted` can never reach Object.prototype.
 */
export function resolvePointer(doc, pointer) {
  const tokens = parsePointer(pointer)
  if (tokens === null) return { found: false, value: undefined }
  let cur = doc
  for (const token of tokens) {
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9][0-9]*)$/.test(token)) return { found: false, value: undefined }
      const idx = Number(token)
      if (idx >= cur.length) return { found: false, value: undefined }
      cur = cur[idx]
    } else if (cur !== null && typeof cur === 'object') {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) return { found: false, value: undefined }
      cur = cur[token]
    } else {
      return { found: false, value: undefined }
    }
  }
  return { found: true, value: cur }
}

/** Decode the fragment part of a URI reference (`#/a/b` or `#anchor`). */
export function decodeFragment(fragment) {
  if (typeof fragment !== 'string') return ''
  const f = fragment.startsWith('#') ? fragment.slice(1) : fragment
  try {
    return decodeURIComponent(f)
  } catch {
    return f
  }
}
