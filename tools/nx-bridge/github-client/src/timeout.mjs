/**
 * Timeout wrapper for transport calls. Provides an `AbortSignal` to the
 * transport and races the call against a timer. The timer is always cleared,
 * so no handles are left open after the call settles.
 */

import { DEFAULTS, LIMITS } from './constants.mjs'

export const TIMEOUT = Symbol('nx.github.timeout')

export function normaliseTimeout(value) {
  if (!Number.isSafeInteger(value) || value <= 0) return DEFAULTS.timeoutMs
  return Math.min(value, LIMITS.timeoutMs)
}

/**
 * Runs `fn(signal)` with a timeout.
 * @template T
 * @param {(signal: AbortSignal) => Promise<T>|T} fn
 * @param {number} timeoutMs
 * @returns {Promise<{ timedOut: true } | { timedOut: false, value: T } | { timedOut: false, error: unknown }>}
 */
export async function withTimeout(fn, timeoutMs) {
  const controller = new AbortController()
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(TIMEOUT)
    }, timeoutMs)
  })
  try {
    const call = Promise.resolve().then(() => fn(controller.signal))
    const winner = await Promise.race([call, timeout])
    if (winner === TIMEOUT) {
      call.catch(() => {})
      return { timedOut: true }
    }
    return { timedOut: false, value: winner }
  } catch (error) {
    return { timedOut: false, error }
  } finally {
    clearTimeout(timer)
  }
}
