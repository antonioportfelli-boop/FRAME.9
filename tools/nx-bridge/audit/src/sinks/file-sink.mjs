/**
 * JSONL file sink behind an injected filesystem.
 *
 * The sink never imports `node:fs`; the caller injects an object with async
 * `mkdir`, `readdir`, `readFile`, `writeFile` and `appendFile` (the subset of
 * `node:fs/promises`). Tests inject `createMemoryFs()`. All paths stay inside `dir`.
 *
 * Layout:
 *   <dir>/<prefix>-000001.jsonl   one entry per line, append-only
 *   <dir>/<prefix>-manifest.json  segment index (rewritten after every append)
 *
 * The manifest is advisory: on open the segments are re-read and recounted, so a
 * crash between "append line" and "write manifest" loses nothing. Corrupt lines are
 * surfaced as placeholder entries so chain verification reports them (breakAt)
 * instead of silently skipping history.
 */
import { SINK_REASONS } from '../reason-codes.mjs'
import { deepFreeze } from '../deep-freeze.mjs'
import { accountEntry, entryLine, newSegment, normalizeRotation, publicSegments, shouldRotate, utf8Length } from './rotation.mjs'

export const FILE_SINK_FORMAT = 'nx-audit-file-sink/v1'
const PREFIX_RE = /^[a-z][a-z0-9-]{0,31}$/

function sinkError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/** Validate a sink directory: absolute or relative POSIX path, no `..`, no NUL. */
export function isSafeDir(dir) {
  if (typeof dir !== 'string' || dir.length === 0 || dir.length > 1024) return false
  if (dir.includes('\0') || dir.includes('\\')) return false
  return !dir.split('/').some((part) => part === '..')
}

function joinPath(dir, name) {
  return `${dir.replace(/\/+$/, '')}/${name}`
}

export function segmentName(prefix, index) {
  return `${prefix}-${String(index).padStart(6, '0')}.jsonl`
}

export function createFileSink({ fs, dir, prefix = 'audit', rotation } = {}) {
  const norm = normalizeRotation(rotation)
  const fsOk =
    fs && ['mkdir', 'readdir', 'readFile', 'writeFile', 'appendFile'].every((m) => typeof fs[m] === 'function')
  const dirOk = isSafeDir(dir)
  const prefixOk = typeof prefix === 'string' && PREFIX_RE.test(prefix)
  const segRe = new RegExp(`^${prefixOk ? prefix : 'audit'}-(\\d{6})\\.jsonl$`)
  const manifestName = `${prefixOk ? prefix : 'audit'}-manifest.json`

  let opened = false
  const entries = []
  const segments = []
  const loadErrors = []

  function configError() {
    if (!fsOk) return SINK_REASONS.fsMissing
    if (!dirOk || !prefixOk) return SINK_REASONS.dirInvalid
    if (!norm.ok) return norm.reason
    return null
  }

  async function readSegment(name, index) {
    let text
    try {
      text = await fs.readFile(joinPath(dir, name), 'utf8')
    } catch {
      loadErrors.push(Object.freeze({ segment: name, line: 0, reason: SINK_REASONS.readFailed }))
      return
    }
    const seg = newSegment(index, name)
    segments.push(seg)
    const lines = String(text).split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    for (let ln = 0; ln < lines.length; ln++) {
      const raw = lines[ln]
      const bytes = utf8Length(`${raw}\n`)
      let parsed = null
      try {
        parsed = JSON.parse(raw)
      } catch {
        parsed = null
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        loadErrors.push(Object.freeze({ segment: name, line: ln + 1, reason: SINK_REASONS.lineCorrupt }))
        // Placeholder keeps positions honest: verifyChain flags it as malformed_entry.
        const placeholder = deepFreeze({ corrupt: true, segment: name, line: ln + 1 })
        entries.push(placeholder)
        seg.entries++
        seg.bytes += bytes
        continue
      }
      const frozen = deepFreeze(parsed)
      accountEntry(seg, frozen, bytes)
      entries.push(frozen)
    }
  }

  /** Load existing segments. Idempotent. Returns `{ ok, reason, loadErrors }`. */
  async function open() {
    const cfg = configError()
    if (cfg) return Object.freeze({ ok: false, reason: cfg, loadErrors: Object.freeze([]) })
    if (opened) return Object.freeze({ ok: true, reason: 'ok', loadErrors: Object.freeze(loadErrors.slice()) })
    try {
      await fs.mkdir(dir, { recursive: true })
    } catch {
      return Object.freeze({ ok: false, reason: SINK_REASONS.writeFailed, loadErrors: Object.freeze([]) })
    }
    let names
    try {
      names = await fs.readdir(dir)
    } catch {
      return Object.freeze({ ok: false, reason: SINK_REASONS.readFailed, loadErrors: Object.freeze([]) })
    }
    if (names.includes(manifestName)) {
      try {
        const m = JSON.parse(await fs.readFile(joinPath(dir, manifestName), 'utf8'))
        if (!m || m.format !== FILE_SINK_FORMAT || !Array.isArray(m.segments)) throw new Error('bad manifest')
      } catch {
        loadErrors.push(Object.freeze({ segment: manifestName, line: 0, reason: SINK_REASONS.manifestCorrupt }))
      }
    }
    const segNames = names
      .map((n) => ({ n, m: segRe.exec(n) }))
      .filter((x) => x.m)
      .map((x) => ({ name: x.n, index: Number(x.m[1]) }))
      .sort((a, b) => a.index - b.index)
    for (const s of segNames) await readSegment(s.name, s.index)
    opened = true
    return Object.freeze({ ok: true, reason: 'ok', loadErrors: Object.freeze(loadErrors.slice()) })
  }

  function manifest() {
    return {
      format: FILE_SINK_FORMAT,
      prefix,
      segments: segments.map((s) => ({ ...s })),
    }
  }

  async function append(entry) {
    const cfg = configError()
    if (cfg) throw sinkError(cfg, 'file sink misconfigured')
    if (!opened) throw sinkError(SINK_REASONS.notOpen, 'file sink not opened')
    const line = entryLine(entry)
    const bytes = utf8Length(line)
    let seg = segments[segments.length - 1]
    let created = false
    if (shouldRotate(seg, bytes, norm.policy)) {
      const index = seg ? seg.index + 1 : 1
      seg = newSegment(index, segmentName(prefix, index))
      created = true
    }
    try {
      await fs.appendFile(joinPath(dir, seg.name), line)
    } catch {
      throw sinkError(SINK_REASONS.writeFailed, 'append failed')
    }
    if (created) segments.push(seg)
    accountEntry(seg, entry, bytes)
    entries.push(deepFreeze(entry))
    try {
      await fs.writeFile(joinPath(dir, manifestName), `${JSON.stringify(manifest(), null, 2)}\n`)
    } catch {
      // The line is durable; the manifest is advisory and is rebuilt on open.
      loadErrors.push(Object.freeze({ segment: manifestName, line: 0, reason: SINK_REASONS.writeFailed }))
    }
  }

  return Object.freeze({
    kind: 'file',
    open,
    append,
    list: () => entries.slice(),
    size: () => entries.length,
    segments: () => publicSegments(segments),
    isOpen: () => opened,
    stats: () =>
      Object.freeze({
        kind: 'file',
        entries: entries.length,
        segments: segments.length,
        bytes: segments.reduce((n, s) => n + s.bytes, 0),
        loadErrors: Object.freeze(loadErrors.slice()),
      }),
  })
}
