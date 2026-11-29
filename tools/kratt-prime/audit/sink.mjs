/** Injected audit sinks. Default is memory. No filesystem writes unless the caller injects them. */

/**
 * @typedef {{ load: () => unknown[], save: (entries: unknown[]) => void }} SinkAdapter
 */

/**
 * In-memory append store. Load returns a shallow copy so callers cannot splice the chain
 * through the returned array; tests tamper by passing a copied array to verify().
 * @returns {SinkAdapter & { kind: 'memory' }}
 */
export function createMemorySink() {
  /** @type {unknown[]} */
  const rows = []
  return {
    kind: 'memory',
    load() {
      return rows.slice()
    },
    save(entries) {
      if (!Array.isArray(entries)) return
      rows.length = 0
      for (const entry of entries) rows.push(entry)
    },
  }
}

/**
 * Wrap a caller-provided adapter. Missing methods fail closed (empty chain / no-op save).
 * @param {Partial<SinkAdapter>|null|undefined} adapter
 * @returns {SinkAdapter}
 */
export function wrapSink(adapter) {
  if (!adapter || typeof adapter !== 'object') return createMemorySink()
  const load = typeof adapter.load === 'function' ? adapter.load.bind(adapter) : () => []
  const save = typeof adapter.save === 'function' ? adapter.save.bind(adapter) : () => {}
  return { load, save }
}
