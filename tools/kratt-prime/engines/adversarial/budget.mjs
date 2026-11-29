/** Logical tick-counter budget. No wall-clock. Overflow is never silently exceeded. */

export class BudgetMeter {
  /**
   * @param {{ computeUnits: number, deadlineMs: number, seed: string }} budget
   */
  constructor(budget) {
    this.computeUnits = budget.computeUnits
    this.deadlineMs = budget.deadlineMs
    this.seed = budget.seed
    this.used = 0
    this.time = 0
  }

  remainingUnits() {
    return this.computeUnits - this.used
  }

  remainingTime() {
    return this.deadlineMs - this.time
  }

  wouldExceed(units, ticks = units) {
    if (!Number.isFinite(units) || !Number.isFinite(ticks) || units < 0 || ticks < 0) {
      return true
    }
    return this.used + units > this.computeUnits || this.time + ticks > this.deadlineMs
  }

  /**
   * Charge only if the full amount fits both limits. Returns false without
   * incrementing when it would overflow, so used/time never exceed the budget.
   */
  tryCharge(units, ticks = units) {
    if (this.wouldExceed(units, ticks)) return false
    this.used += units
    this.time += ticks
    return true
  }
}

export const COST = Object.freeze({
  start: 1,
  claim: 2,
  citation: 1,
  engineResult: 3,
  checkPass: 1,
  report: 1,
})
