/**
 * The only module in this package that reads the environment.
 *
 * It returns presence and a 12-hex sha256 fingerprint. The raw key is kept in
 * a closure that nothing in this wave consumes: the live path is denied, and
 * the injected transport receives a redacted request descriptor only.
 */
import { ENV_NAMES, publicTokenState, resolveToken } from '../_common/integration-api.mjs'

/**
 * @param {{ env?: Record<string, string|undefined> }} [options]
 *   Pass `env` explicitly (tests always pass `{}` or a fixture). When omitted
 *   the process environment is consulted, by name only.
 */
export function resolveOpenaiToken({ env } = {}) {
  const source = env && typeof env === 'object' ? env : globalThis.process?.env ?? {}
  const resolved = resolveToken(source, ENV_NAMES.openai)
  return Object.freeze({
    public: publicTokenState(resolved),
    /** True when a key exists. The adapter still defaults to the mock. */
    present: resolved.present,
  })
}

export const OPENAI_ENV_NAMES = ENV_NAMES.openai
