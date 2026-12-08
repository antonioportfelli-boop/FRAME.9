/**
 * Minimal in-memory filesystem implementing exactly the async subset the file sink
 * needs: mkdir, readdir, readFile, writeFile, appendFile. Tests inject it instead of
 * `node:fs/promises` so no test ever touches the real disk.
 *
 * Fault injection: `fail(op, predicate)` makes the next matching call reject with an
 * Error whose `code` is `EIO`; `latency` (an async function) is awaited before every
 * operation so tests can interleave concurrent appends deterministically.
 */

function normalize(path) {
  const parts = String(path).split('/').filter((p) => p && p !== '.')
  return `/${parts.join('/')}`
}

function parentOf(path) {
  const p = normalize(path)
  const idx = p.lastIndexOf('/')
  return idx <= 0 ? '/' : p.slice(0, idx)
}

function fsError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

export function createMemoryFs({ latency = null } = {}) {
  const files = new Map()
  const dirs = new Set(['/'])
  const faults = []
  const calls = []

  async function gate(op, path) {
    calls.push({ op, path: normalize(path) })
    if (typeof latency === 'function') await latency(op, normalize(path))
    const i = faults.findIndex((f) => f.op === op && f.predicate(normalize(path)))
    if (i >= 0) {
      const [fault] = faults.splice(i, 1)
      throw fsError(fault.code, `${op} failed: injected fault`)
    }
  }

  function requireDir(path) {
    if (!dirs.has(parentOf(path))) throw fsError('ENOENT', `no such directory: ${parentOf(path)}`)
  }

  return Object.freeze({
    async mkdir(path, { recursive = false } = {}) {
      await gate('mkdir', path)
      const p = normalize(path)
      if (dirs.has(p)) {
        if (!recursive) throw fsError('EEXIST', `exists: ${p}`)
        return undefined
      }
      if (files.has(p)) throw fsError('ENOTDIR', `is a file: ${p}`)
      if (!recursive && !dirs.has(parentOf(p))) throw fsError('ENOENT', `no parent: ${p}`)
      const parts = p.split('/').filter(Boolean)
      let cur = ''
      for (const part of parts) {
        cur += `/${part}`
        if (files.has(cur)) throw fsError('ENOTDIR', `is a file: ${cur}`)
        dirs.add(cur)
      }
      return undefined
    },
    async readdir(path) {
      await gate('readdir', path)
      const p = normalize(path)
      if (!dirs.has(p)) throw fsError('ENOENT', `no such directory: ${p}`)
      const prefix = p === '/' ? '/' : `${p}/`
      const names = new Set()
      for (const key of [...files.keys(), ...dirs]) {
        if (key !== p && key.startsWith(prefix)) {
          const rest = key.slice(prefix.length)
          if (rest && !rest.includes('/')) names.add(rest)
        }
      }
      return [...names].sort()
    },
    async readFile(path) {
      await gate('readFile', path)
      const p = normalize(path)
      if (!files.has(p)) throw fsError('ENOENT', `no such file: ${p}`)
      return files.get(p)
    },
    async writeFile(path, data) {
      await gate('writeFile', path)
      const p = normalize(path)
      requireDir(p)
      files.set(p, String(data))
    },
    async appendFile(path, data) {
      await gate('appendFile', path)
      const p = normalize(path)
      requireDir(p)
      files.set(p, (files.get(p) ?? '') + String(data))
    },
    /** Test helper: make the next matching `op` call fail. */
    fail(op, predicate = () => true, code = 'EIO') {
      faults.push({ op, predicate, code })
    },
    /** Test helper: raw file contents (for tamper tests). */
    peek: (path) => files.get(normalize(path)),
    /** Test helper: overwrite raw file contents (simulates out-of-band tampering). */
    poke(path, data) {
      files.set(normalize(path), String(data))
    },
    /** Test helper: list every file path. */
    paths: () => [...files.keys()].sort(),
    /** Test helper: recorded calls. */
    calls: () => calls.slice(),
  })
}
