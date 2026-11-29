/**
 * Logical compute-unit meter. No wall clock: every unit of work is a tick.
 * One tick costs one compute unit and advances the logical clock by MS_PER_TICK.
 * charge() refuses (returns false) instead of overrunning, so the budget can never be silently exceeded.
 */
export const MS_PER_TICK = 1
export const UNIT_COSTS = Object.freeze({ pivot: 1, node: 1 })

export function createMeter({ computeUnits, deadlineMs }) {
  const cuLimit = Math.floor(computeUnits)
  const msLimit = Math.floor(deadlineMs / MS_PER_TICK)
  const limit = Math.min(cuLimit, msLimit)
  const counts = { pivot: 0, node: 0 }
  let used = 0
  let exhausted = null
  return {
    charge(kind) {
      const cost = UNIT_COSTS[kind]
      if (exhausted) return false
      if (used + cost > limit) {
        exhausted = cuLimit <= msLimit ? 'compute_units' : 'deadline_ms'
        return false
      }
      used += cost
      counts[kind] += 1
      return true
    },
    get used() {
      return used
    },
    get exhausted() {
      return exhausted
    },
    snapshot() {
      return {
        computeUnitsBudget: cuLimit,
        deadlineMsBudget: Math.floor(deadlineMs),
        effectiveTickLimit: limit,
        computeUnitsUsed: used,
        logicalMsUsed: used * MS_PER_TICK,
        pivots: counts.pivot,
        nodes: counts.node,
        unitCosts: { ...UNIT_COSTS },
        msPerTick: MS_PER_TICK,
        exhaustedBy: exhausted,
      }
    },
  }
}
