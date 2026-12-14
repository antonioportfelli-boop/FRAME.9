/** Deep-freeze plain data (objects and arrays). Already-frozen nodes are skipped. */
export function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const k of Object.keys(value)) deepFreeze(value[k])
  return Object.freeze(value)
}

/** Structured deep clone for JSON-ish data (no functions, no cycles). */
export function cloneData(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(cloneData)
  const out = {}
  for (const k of Object.keys(value)) out[k] = cloneData(value[k])
  return out
}
