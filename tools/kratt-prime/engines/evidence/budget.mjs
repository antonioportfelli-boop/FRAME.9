/**
 * Logical compute meter. No wall clock: every hash/check costs units, and the deadline is
 * converted to units at LOGICAL_MS_PER_UNIT so results never depend on machine speed.
 */
export const LOGICAL_MS_PER_UNIT = 1

export class BudgetExceeded extends Error {
  constructor() {
    super('budget_exceeded')
    this.code = 'budget_exceeded'
  }
}

export function createMeter(computeUnits = Number.MAX_SAFE_INTEGER, deadlineMs = Number.MAX_SAFE_INTEGER) {
  const limit = Math.max(0, Math.min(Math.floor(computeUnits), Math.floor(deadlineMs / LOGICAL_MS_PER_UNIT)))
  const meter = {
    used: 0,
    limit,
    tick(units = 1) {
      if (meter.used + units > limit) {
        meter.used = limit
        throw new BudgetExceeded()
      }
      meter.used += units
    },
  }
  return meter
}

export function unlimitedMeter() {
  return createMeter()
}
