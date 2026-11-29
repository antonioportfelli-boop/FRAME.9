/** Logical tick-counter budget. No wall clock. Never exceeds the tighter cap. */

export function createBudget(budget) {
  const computeUnits = budget.computeUnits
  const deadlineMs = budget.deadlineMs
  const cap = Math.min(computeUnits, deadlineMs)
  let ticks = 0
  let overflow = false
  return {
    seed: budget.seed,
    get overflow() {
      return overflow
    },
    used() {
      return ticks
    },
    charge(n = 1) {
      if (overflow) return false
      if (!Number.isFinite(n) || n < 0) {
        overflow = true
        return false
      }
      const next = ticks + n
      if (next > cap) {
        overflow = true
        ticks = cap
        return false
      }
      ticks = next
      return true
    },
  }
}
