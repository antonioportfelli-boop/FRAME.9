/**
 * Blind judge. Input carries only opaque entry ids, answers, and the case (including the
 * hidden realized outcomes). It never receives profile ids, strategies or traces.
 * Score = realized value of the chosen candidate, min-max normalised within the case.
 * Returns `{ [entryId]: number in [0,1] }`, or null on malformed input. Never throws.
 */
export function blindJudge(input) {
  try {
    const realized = input?.case?.hidden?.realized
    const entries = input?.entries
    if (!realized || typeof realized !== 'object' || !Array.isArray(entries)) return null
    const values = Object.values(realized)
    if (values.length === 0 || !values.every((v) => typeof v === 'number' && Number.isFinite(v))) return null
    const lo = Math.min(...values)
    const hi = Math.max(...values)
    const scores = {}
    for (const e of entries) {
      if (typeof e?.entryId !== 'string') return null
      const v = Object.hasOwn(realized, e.answer) ? realized[e.answer] : null
      scores[e.entryId] = v === null ? 0 : hi === lo ? 1 : Math.round(((v - lo) / (hi - lo)) * 1e6) / 1e6
    }
    return scores
  } catch {
    return null
  }
}
