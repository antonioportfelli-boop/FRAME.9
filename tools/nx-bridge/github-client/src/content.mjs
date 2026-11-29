/**
 * Helpers for `contents.*` payloads. All functions are pure and never throw.
 */

const BASE64_RE = /^[A-Za-z0-9+/\r\n]*={0,2}[\r\n]*$/

/**
 * Decodes the base64 `content` of a file object returned by `contents.get` or
 * `contents.getReadme`.
 * @returns {{ ok: true, text: string, bytes: number } | { ok: false, problem: string }}
 */
export function decodeFileContent(file) {
  if (!file || typeof file !== 'object' || Array.isArray(file)) return { ok: false, problem: 'not a file object' }
  if (file.type !== undefined && file.type !== 'file') return { ok: false, problem: `type is ${String(file.type)}` }
  if (typeof file.content !== 'string') return { ok: false, problem: 'content is missing' }
  const encoding = file.encoding ?? 'base64'
  if (encoding === 'none' || encoding === '') return { ok: false, problem: 'content not inlined (file too large)' }
  if (encoding === 'utf-8' || encoding === 'utf8') return { ok: true, text: file.content, bytes: Buffer.byteLength(file.content, 'utf8') }
  if (encoding !== 'base64') return { ok: false, problem: `unsupported encoding ${String(encoding)}` }
  if (!BASE64_RE.test(file.content)) return { ok: false, problem: 'content is not base64' }
  try {
    const buf = Buffer.from(file.content.replace(/[\r\n]/g, ''), 'base64')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return { ok: true, text, bytes: buf.length }
  } catch {
    return { ok: false, problem: 'content is not valid UTF-8 text' }
  }
}

/** Summarises a directory listing into counts per entry type. */
export function summariseDirectory(entries) {
  const summary = { file: 0, dir: 0, symlink: 0, submodule: 0, other: 0, names: [] }
  if (!Array.isArray(entries)) return summary
  for (const entry of entries) {
    const type = entry && typeof entry === 'object' ? entry.type : null
    if (type === 'file' || type === 'dir' || type === 'symlink' || type === 'submodule') summary[type] += 1
    else summary.other += 1
    if (entry && typeof entry.name === 'string') summary.names.push(entry.name)
  }
  summary.names.sort()
  return summary
}
