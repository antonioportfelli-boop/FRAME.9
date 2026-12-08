/**
 * Seeded generators for synthetic secret-shaped strings. Every generated secret is
 * random per seed, so none is a real credential, and the random "tail" is returned
 * separately so tests can assert the tail never survives redaction.
 */
import { ALNUM, createPrng } from '../../_common/prng.mjs'

const HOMOGLYPH_SWAPS = Object.freeze({
  a: ['а', 'α'],
  c: ['с', 'ϲ'],
  e: ['е', 'ε'],
  h: ['һ'],
  i: ['і', 'ι'],
  o: ['о', 'ο'],
  p: ['р', 'ρ'],
  s: ['ѕ'],
  t: ['т'],
  k: ['к', 'κ'],
  x: ['х', 'χ'],
  y: ['у'],
  B: ['В', 'Β'],
  _: ['＿'],
  '-': ['‐', '–'],
})

const ZERO_WIDTH = Object.freeze(['\u200b', '\u200c', '\u200d', '\u2060', '\ufeff', '\u00ad'])

/** Families of secrets. `make(tail)` builds the full string around a random tail. */
export const SECRET_FAMILIES = Object.freeze([
  { name: 'openai', prefix: 'sk-', make: (t) => `sk-${t}` },
  { name: 'openai_proj', prefix: 'sk-proj-', make: (t) => `sk-proj-${t}` },
  { name: 'github_ghp', prefix: 'ghp_', make: (t) => `ghp_${t}` },
  { name: 'github_gho', prefix: 'gho_', make: (t) => `gho_${t}` },
  { name: 'github_ghs', prefix: 'ghs_', make: (t) => `ghs_${t}` },
  { name: 'github_pat', prefix: 'github_pat_', make: (t) => `github_pat_${t}` },
  { name: 'netlify_nfp', prefix: 'nfp_', make: (t) => `nfp_${t}` },
  { name: 'netlify_nf', prefix: 'nf_', make: (t) => `nf_${t}` },
  { name: 'bearer', prefix: 'Bearer ', make: (t) => `Bearer ${t}` },
  { name: 'basic', prefix: 'Basic ', make: (t) => `Basic ${t}` },
])

/** Apply homoglyph substitution to the prefix part only (tail stays ASCII). */
export function confuse(prng, prefix) {
  let out = ''
  for (const ch of prefix) {
    const swaps = HOMOGLYPH_SWAPS[ch]
    out += swaps && prng.bool(0.5) ? prng.pick(swaps) : ch
  }
  return out
}

/** Insert zero-width characters at random positions inside the prefix. */
export function sprinkleZeroWidth(prng, s) {
  let out = ''
  for (const ch of s) {
    out += ch
    if (prng.bool(0.3)) out += prng.pick(ZERO_WIDTH)
  }
  return out
}

/** Convert ASCII letters/digits/underscore of the prefix to fullwidth forms. */
export function fullwidth(s) {
  let out = ''
  for (const ch of s) {
    const cp = ch.codePointAt(0)
    out += cp >= 0x21 && cp <= 0x7e ? String.fromCodePoint(cp + 0xfee0) : ch
  }
  return out
}

/**
 * Generate one secret. Returns `{ text, tail, family, variant }`. The tail is
 * 16–40 random alphanumerics and always contains a digit and both letter cases.
 */
export function generateSecret(prng) {
  const family = prng.pick(SECRET_FAMILIES)
  const len = prng.int(16, 40)
  let tail = prng.chars(ALNUM, len - 3) + prng.chars('ABCDEFGHJKLMNPQRSTUVWXYZ', 1) + prng.chars('abcdefghijkmnopqrstuvwxyz', 1) + prng.chars('23456789', 1)
  if (family.name === 'basic' || family.name === 'bearer') tail = tail.slice(0, Math.max(10, tail.length))
  const variant = prng.pick(['plain', 'homoglyph', 'zero_width', 'fullwidth', 'mixed', 'upper'])
  let prefix = family.prefix
  if (variant === 'homoglyph') prefix = confuse(prng, prefix)
  else if (variant === 'zero_width') prefix = sprinkleZeroWidth(prng, prefix)
  else if (variant === 'fullwidth') prefix = fullwidth(prefix)
  else if (variant === 'mixed') prefix = sprinkleZeroWidth(prng, confuse(prng, prefix))
  else if (variant === 'upper') prefix = prefix.toUpperCase()
  return { text: `${prefix}${tail}`, tail, family: family.name, variant }
}

/** Opaque high-entropy token (no prefix), base64url alphabet, 40–64 chars. */
export function generateOpaqueToken(prng) {
  const len = prng.int(40, 64)
  const body = prng.chars(ALNUM, len - 3) + 'Q' + 'q' + '7'
  return { text: body, tail: body, family: 'opaque', variant: 'base64ish' }
}

/** Synthetic JWT made of random base64url segments. */
export function generateJwt(prng) {
  const seg = (n) => prng.chars(ALNUM, n)
  const tail = seg(prng.int(20, 40))
  return { text: `eyJ${seg(12)}.eyJ${seg(16)}.${tail}`, tail, family: 'jwt', variant: 'plain' }
}

export { createPrng }
