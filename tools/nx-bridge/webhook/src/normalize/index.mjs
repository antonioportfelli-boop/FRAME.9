/** Normaliser dispatch by source. */
import { findSideEffectRequest } from '../side-effects.mjs'
import { normalizeGithub } from './github.mjs'
import { normalizeNetlify } from './netlify.mjs'
import { normalizeNx } from './nx.mjs'
import { normalizeOpenai } from './openai.mjs'
import { fail } from './util.mjs'

const BY_SOURCE = Object.freeze({
  github: normalizeGithub,
  netlify: normalizeNetlify,
  openai: normalizeOpenai,
  nx: normalizeNx,
})

/**
 * Normalise a verified, parsed payload. Never throws.
 * Any provider payload carrying a side-effect request is flagged with `deny`
 * so the handler answers `denied_side_effect`; nx already maps it to nx.deny.
 */
export function normalizeEvent(source, event, payload) {
  const fn = BY_SOURCE[source]
  if (!fn) return fail('unknown_source', source)
  let result
  try {
    result = fn(event, payload)
  } catch {
    return fail('internal_error', 'normaliser fault')
  }
  if (!result.ok) return result
  if (source !== 'nx') {
    const smuggled = findSideEffectRequest(payload)
    if (smuggled) return { ...result, deny: { sideEffect: smuggled.sideEffect, field: smuggled.field } }
  }
  return result
}

export { normalizeGithub, normalizeNetlify, normalizeNx, normalizeOpenai }
