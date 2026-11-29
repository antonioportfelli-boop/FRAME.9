/**
 * Typed engine errors. `run()` converts every EngineError into a frozen
 * result (`fail_closed` for input/math, `reject` for budget); nothing escapes.
 */
export class EngineError extends Error {
  constructor(category, code, detail = '') {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'EngineError'
    this.category = category
    this.code = code
  }

  get reason() {
    return `${this.category}:${this.code}`
  }
}

export const inputError = (code, detail) => new EngineError('input', code, detail)
export const mathError = (code, detail) => new EngineError('math', code, detail)
export const budgetError = (code, detail) => new EngineError('budget', code, detail)
