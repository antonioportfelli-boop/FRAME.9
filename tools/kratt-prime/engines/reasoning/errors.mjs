/** Internal error types and the logical budget meter. Never escape run(). */

/** Structural or semantic input problem: maps to status `fail_closed`. */
export class InputError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

/** Logical budget exhausted: maps to status `reject` with partial compute. */
export class BudgetError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

/** A pluggable rater misbehaved (threw, or returned a non-number/out of range). */
export class RaterError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

/**
 * Logical tick counter. One tick is one compute unit and one logical
 * millisecond, so `deadlineMs` is enforced without reading a wall clock.
 * A tick that would cross either limit throws before it is counted, so
 * `used` never exceeds the budget.
 */
export function createMeter(computeUnits = Infinity, deadlineMs = Infinity) {
  let used = 0
  return {
    tick(n = 1) {
      if (used + n > computeUnits) throw new BudgetError('compute_units_exceeded')
      if (used + n > deadlineMs) throw new BudgetError('deadline_exceeded')
      used += n
    },
    get used() {
      return used
    },
  }
}
