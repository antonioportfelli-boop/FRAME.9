/**
 * Content-Type parsing (RFC 9110 media-type with parameters) and per-source
 * allow lists. Only UTF-8 (or absent) charsets are accepted because the
 * signature is computed over the UTF-8 bytes of the body.
 */

export const ALLOWED_MEDIA_TYPES = Object.freeze({
  github: Object.freeze(['application/json', 'application/x-www-form-urlencoded']),
  netlify: Object.freeze(['application/json']),
  openai: Object.freeze(['application/json']),
  nx: Object.freeze(['application/json']),
})

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

/** Parse a Content-Type value. Never throws. */
export function parseContentType(value) {
  if (typeof value !== 'string' || value.trim() === '') return { ok: false, detail: 'missing' }
  const parts = []
  let current = ''
  let inQuote = false
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (inQuote) {
      if (ch === '\\' && i + 1 < value.length) {
        current += value[i + 1]
        i += 1
        continue
      }
      if (ch === '"') inQuote = false
      else current += ch
      continue
    }
    if (ch === '"') {
      inQuote = true
      continue
    }
    if (ch === ';') {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (inQuote) return { ok: false, detail: 'unterminated quote' }
  parts.push(current)
  const essence = parts[0].trim().toLowerCase()
  const slash = essence.indexOf('/')
  if (slash <= 0 || slash === essence.length - 1) return { ok: false, detail: 'not type/subtype' }
  const type = essence.slice(0, slash)
  const subtype = essence.slice(slash + 1)
  if (!TOKEN.test(type) || !TOKEN.test(subtype)) return { ok: false, detail: 'bad token' }
  const params = {}
  for (const raw of parts.slice(1)) {
    const p = raw.trim()
    if (p === '') continue
    const eq = p.indexOf('=')
    if (eq <= 0) return { ok: false, detail: 'bad parameter' }
    const name = p.slice(0, eq).trim().toLowerCase()
    const val = p.slice(eq + 1).trim()
    if (!TOKEN.test(name)) return { ok: false, detail: 'bad parameter name' }
    if (Object.prototype.hasOwnProperty.call(params, name)) return { ok: false, detail: `duplicate parameter ${name}` }
    params[name] = val
  }
  return { ok: true, essence, type, subtype, params }
}

/** Check a Content-Type against the allow-list for a source. */
export function checkContentType(source, value, allowed = ALLOWED_MEDIA_TYPES) {
  const parsed = parseContentType(value)
  if (!parsed.ok) return { ok: false, code: 'unsupported_media_type', detail: parsed.detail }
  const list = allowed[source]
  if (!list || !list.includes(parsed.essence)) return { ok: false, code: 'unsupported_media_type', detail: parsed.essence }
  const charset = parsed.params.charset
  if (charset !== undefined && charset.toLowerCase() !== 'utf-8' && charset.toLowerCase() !== 'utf8') {
    return { ok: false, code: 'unsupported_media_type', detail: `charset ${charset}` }
  }
  return { ok: true, essence: parsed.essence, form: parsed.essence === 'application/x-www-form-urlencoded' }
}
