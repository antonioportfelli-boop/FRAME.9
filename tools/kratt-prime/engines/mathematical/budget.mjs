import { budgetError } from './errors.mjs'

/**
 * Logical budget. No wall clock is read: every arithmetic step charges ticks,
 * one tick = one compute unit, and TICKS_PER_LOGICAL_MS ticks = one logical ms.
 * Exceeding either limit throws a budget EngineError (mapped to `reject`).
 */
export const TICKS_PER_LOGICAL_MS = 100

export class TickMeter {
  constructor(computeUnits, deadlineMs) {
    this.limit = Math.floor(computeUnits)
    this.deadlineMs = deadlineMs
    this.deadlineTicks = Math.floor(deadlineMs * TICKS_PER_LOGICAL_MS)
    this.used = 0
  }

  tick(n = 1) {
    this.used += n
    if (this.used > this.limit) throw budgetError('compute_units_exceeded', `${this.used} > ${this.limit}`)
    if (this.used > this.deadlineTicks) throw budgetError('deadline_exceeded', `logical ms > ${this.deadlineMs}`)
  }

  get logicalMs() {
    return Math.ceil(this.used / TICKS_PER_LOGICAL_MS)
  }

  /** Units consumed, never reported above the granted limit. */
  get reported() {
    return Math.min(this.used, Math.max(this.limit, 0))
  }
}
