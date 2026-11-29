import { inputError, mathError } from './errors.mjs'

/**
 * Unit tags as dimension maps {symbol: exponent}. Every symbol is its own base
 * dimension: no conversions are performed, so `km` and `m` are different tags
 * and adding them fails closed just like `m + s`. Syntax: `kg*m^2/s^2`, where
 * each `/` divides only the next factor (`kg/m/s` = kg·m⁻¹·s⁻¹). `1` or '' is
 * dimensionless.
 */
const FACTOR = /^([A-Za-z_][A-Za-z0-9_]{0,15})(?:\^(-?\d{1,2}))?$/
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_UNIT_LENGTH = 128
export const MAX_UNIT_EXPONENT = 64

function freezeDims(entries) {
  const out = Object.create(null)
  for (const [k, v] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (v === 0) continue
    if (Math.abs(v) > MAX_UNIT_EXPONENT) throw mathError('overflow', `unit exponent of ${k}`)
    out[k] = v
  }
  return Object.freeze(out)
}

export const DIMENSIONLESS = freezeDims([])

export function mulDims(a, b, sign = 1) {
  const acc = new Map(Object.entries(a))
  for (const [k, v] of Object.entries(b)) acc.set(k, (acc.get(k) ?? 0) + sign * v)
  return freezeDims([...acc])
}

export function divDims(a, b) {
  return mulDims(a, b, -1)
}

export function powDims(a, k) {
  return freezeDims(Object.entries(a).map(([s, e]) => [s, e * k]))
}

export function isDimensionless(a) {
  return Object.keys(a).length === 0
}

export function equalDims(a, b) {
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => a[k] === b[k])
}

export function parseUnit(text) {
  if (text === undefined) return DIMENSIONLESS
  if (typeof text !== 'string' || text.length > MAX_UNIT_LENGTH) throw inputError('invalid_unit')
  const src = text.replace(/\s+/g, '')
  if (src === '' || src === '1') return DIMENSIONLESS
  const parts = src.split(/([*/])/)
  let dims = DIMENSIONLESS
  for (let i = 0; i < parts.length; i += 2) {
    const m = FACTOR.exec(parts[i])
    if (!m || FORBIDDEN.has(m[1])) throw inputError('invalid_unit', parts[i].slice(0, 20))
    const exp = m[2] === undefined ? 1 : Number(m[2])
    if (exp === 0) throw inputError('invalid_unit', 'zero exponent')
    dims = mulDims(dims, freezeDims([[m[1], exp]]), i > 0 && parts[i - 1] === '/' ? -1 : 1)
  }
  return dims
}

export function formatUnit(a) {
  const fmt = (s, e) => (e === 1 ? s : `${s}^${e}`)
  const entries = Object.entries(a)
  const num = entries.filter(([, e]) => e > 0).map(([s, e]) => fmt(s, e))
  const den = entries.filter(([, e]) => e < 0).map(([s, e]) => fmt(s, -e))
  if (num.length === 0 && den.length === 0) return '1'
  return (num.length ? num.join('*') : '1') + den.map((d) => `/${d}`).join('')
}
